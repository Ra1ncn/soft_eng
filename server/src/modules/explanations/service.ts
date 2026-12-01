import { randomUUID } from "node:crypto";
import type { AiExplanation, Prisma } from "../../generated/prisma/client.ts";
import { prisma } from "../../lib/prisma.ts";
import { AppError } from "../../lib/errors.ts";
import { reservedTokens, settings, type Settings } from "./adapter.ts";
import {
  inputSchema, outputSchema, validateOutput, type Command, type ExplanationInput,
  type ExplanationState, type Failure,
} from "./contracts.ts";

type Tx = Prisma.TransactionClient;
type Claim = { attemptId: string; id: string; reserve: number; input: ExplanationInput; config: Settings };
const maxAttempts = 3;

async function eligibleAnswer(studentId: string, submissionId: string, questionId: string) {
  const answer = await prisma.submissionAnswer.findFirst({
    where: { submissionId, questionId, submission: { studentId } },
    select: {
      id: true, outcome: true, submission: { select: { gradeStatus: true } },
      selectedOptions: { select: { id: true } },
      question: { select: {
        type: true, prompt: true, options: { orderBy: { position: "asc" }, select: { id: true, text: true, isCorrect: true } },
      } },
    },
  });
  if (!answer) throw new AppError("NOT_FOUND", "This submitted question is unavailable.");
  if (answer.submission.gradeStatus !== "GRADED" || !answer.outcome || answer.outcome === "CORRECT")
    throw new AppError("CONFLICT", "Explanations are available on incorrect or unanswered graded questions.");
  return answer;
}
function buildInput(answer: Awaited<ReturnType<typeof eligibleAnswer>>): ExplanationInput {
  const { question } = answer;
  const selected = new Set(answer.selectedOptions.map(option => option.id));
  const options = question.options.map((option, i) => ({ ref: "O" + (i + 1), text: option.text.trim() }));
  const key = question.options.flatMap((option, i) => option.isCorrect ? [options[i].ref] : []);
  const picks = question.options.flatMap((option, i) => selected.has(option.id) ? [options[i].ref] : []);
  if (selected.size !== picks.length || key.length === 0 || (picks.length === 0) !== (answer.outcome === "UNANSWERED") ||
    (key.length === picks.length && key.every(ref => picks.includes(ref))) ||
    (question.type === "SINGLE_CHOICE" && (picks.length > 1 || key.length !== 1))) {
    throw new AppError("INTERNAL_ERROR", "Stored grade and selections are inconsistent.");
  }
  const parsed = inputSchema.safeParse({ schemaVersion: "1", question: { type: question.type, prompt: question.prompt.trim(), options },
    correctOptionRefs: key, selectedOptionRefs: picks, outcome: answer.outcome });
  if (!parsed.success) throw new AppError("AI_CONTEXT_UNSUPPORTED", "This question is outside the explanation format limits.");
  return parsed.data;
}
async function checkPrivacy(tx: Tx, input: ExplanationInput) {
  const content = [input.question.prompt, ...input.question.options.map(opt => opt.text)].join("\n").normalize("NFKC").toLowerCase();
  const normalized = " " + content.replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
  const identified = await tx.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM "User" WHERE role = 'STUDENT' AND (
        strpos(${content}, lower(email)) > 0 OR strpos(${content}, lower(id)) > 0 OR
        (length(trim(name)) > 0 AND strpos(${normalized}, ' ' || lower(trim(regexp_replace(name, '[^[:alnum:]]+', ' ', 'g'))) || ' ') > 0)
      )
    ) AS found`;
  if (identified[0]?.found || /\b[^\s@]+@[^\s@]+\.[^\s@]+\b/u.test(content)) {
    throw new AppError("AI_CONTEXT_UNSUPPORTED", "This question contains identifying information and cannot be sent for explanation.");
  }
}
function view(row: AiExplanation | null): ExplanationState {
  if (!row) return { status: "IDLE", attempt: 0 };
  if (row.status === "PENDING") return { status: "PENDING", attempt: row.attempt, pollAfterMs: 1000 };
  if (row.status === "READY" && row.generatedAt && (row.source === "LIVE" || row.source === "FIXTURE")) {
    return { status: "READY", attempt: row.attempt, generatedAt: row.generatedAt.toISOString(),
      source: row.source, content: outputSchema.parse(row.content) };
  }
  if (row.status === "FAILED")
    return { status: "FAILED", attempt: row.attempt, reason: (row.failureReason ?? "PROVIDER_ERROR") as Failure, canRetry: row.attempt < maxAttempts };
  throw new AppError("INTERNAL_ERROR", "Invalid stored explanation state.");
}
async function current(tx: Tx, answerId: string, config: Settings): Promise<AiExplanation | null> {
  const match = { submissionAnswerId: answerId, generationVersion: config.version };
  let row = await tx.aiExplanation.findUnique({ where: { submissionAnswerId_generationVersion: match } });
  // A disabled installation may have removed all provider settings. Recover its latest saved live feedback.
  if (!row && !config.enabled && config.source === "LIVE") {
    row = await tx.aiExplanation.findFirst({
      where: { submissionAnswerId: answerId, source: "LIVE", status: "READY" }, orderBy: { generatedAt: "desc" },
    });
  }
  if (!row || row.status !== "PENDING" || !row.leaseExpiresAt || row.leaseExpiresAt.getTime() > Date.now()) return row;
  const finishedAt = new Date();
  const ended = await tx.aiExplanation.updateMany({
    where: { id: row.id, attemptId: row.attemptId, status: "PENDING" },
    data: { status: "FAILED", failureReason: "TIMEOUT", leaseExpiresAt: null },
  });
  if (ended.count) await tx.aiUsage.updateMany({ where: { id: row.attemptId, outcome: "PENDING" }, data: { outcome: "TIMEOUT", finishedAt } });
  return tx.aiExplanation.findUnique({ where: { id: row.id } });
}
export async function getExplanation(studentId: string, submissionId: string, questionId: string, config = settings()) {
  const answer = await eligibleAnswer(studentId, submissionId, questionId);
  const state = await prisma.$transaction(async tx => view(await current(tx, answer.id, config)));
  if (state.status === "READY") console.info("Explanation cache read", { source: state.source });
  return state;
}

export class UsageLimitError extends AppError {
  constructor(readonly retryAfter: number) { super("AI_LIMIT_REACHED", "The explanation allowance has been reached. Try again later."); }
}
async function checkAllowance(tx: Tx, studentId: string, config: Settings, reserve: number, now: Date) {
  if (config.source === "FIXTURE") return;
  const hourStart = new Date(now.getTime() - 3600000);
  const calls = await tx.aiUsage.findMany({
    where: { studentId, source: "LIVE", startedAt: { gt: hourStart } }, orderBy: { startedAt: "asc" },
    take: config.hourlyLimit, select: { startedAt: true },
  });
  if (calls.length >= config.hourlyLimit)
    throw new UsageLimitError(Math.max(1, Math.ceil((calls[0].startedAt.getTime() - hourStart.getTime()) / 1000)));
  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 0, 0, 0);
  const { _sum } = await tx.aiUsage.aggregate({ where: { source: "LIVE", startedAt: { gte: dayStart } }, _sum: { chargedTokens: true } });
  if ((_sum.chargedTokens ?? 0) + reserve > config.dailyBudget)
    throw new UsageLimitError(Math.max(1, Math.ceil((dayStart.getTime() + 86400000 - now.getTime()) / 1000)));
}
async function finish(claim: Claim) {
  const { input, config, attemptId } = claim;
  const signal = AbortSignal.timeout(config.timeoutMs);
  let reason: Failure = "PROVIDER_ERROR";
  let content = null;
  let inputTokens = null, outputTokens = null;
  try {
    const result = await config.adapter(input, signal);
    inputTokens = result.usage?.inputTokens ?? null;
    outputTokens = result.usage?.outputTokens ?? null;
    if (signal.aborted) reason = "TIMEOUT";
    else if (result.kind === "failure") reason = result.reason;
    else {
      content = validateOutput(result.content, input);
      if (!content) reason = "INVALID_OUTPUT";
    }
  } catch { reason = signal.aborted ? "TIMEOUT" : "PROVIDER_ERROR"; }
  const finishedAt = new Date();
  await prisma.$transaction(async tx => {
    const wrote = await tx.aiExplanation.updateMany({
      where: { id: claim.id, attemptId, status: "PENDING" },
      data: content
        ? { status: "READY", content, generatedAt: finishedAt, failureReason: null, leaseExpiresAt: null }
        : { status: "FAILED", failureReason: reason, leaseExpiresAt: null },
    });
    if (!wrote.count) return; // A lease expired and a newer attempt owns this question.
    const chargedTokens = inputTokens !== null && outputTokens !== null ? Math.min(2147483647, inputTokens + outputTokens) : claim.reserve;
    await tx.aiUsage.update({ where: { id: attemptId }, data: {
      outcome: content ? "READY" : reason, finishedAt, inputTokens, outputTokens, chargedTokens,
    } });
  });
}
export async function requestExplanation(studentId: string, submissionId: string, questionId: string, command: Command, config = settings()) {
  const answer = await eligibleAnswer(studentId, submissionId, questionId);
  const result = await prisma.$transaction(async (tx): Promise<{ state: ExplanationState; claim?: Claim }> => {
    // Serialize the short read/reserve operation across instances; generation runs after commit.
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(772135001::bigint)`;
    const old = await current(tx, answer.id, config);
    const state = view(old);
    if (state.status === "READY" || state.status === "PENDING") return { state };
    if (state.status === "FAILED" && (command.action === "generate" || !state.canRetry || command.afterAttempt !== state.attempt)) return { state };
    if (state.status === "IDLE" && command.action === "retry") throw new AppError("CONFLICT", "There is no failed attempt to retry.");
    if (!config.enabled) throw new AppError("AI_NOT_CONFIGURED", "Explanations are unavailable until a model is configured.");
    const input = buildInput(answer);
    const reserve = reservedTokens(input, config);
    if (reserve > config.contextLimit) throw new AppError("AI_CONTEXT_UNSUPPORTED", "This question exceeds the explanation context limit.");
    await checkPrivacy(tx, input);
    const startedAt = new Date();
    await checkAllowance(tx, studentId, config, reserve, startedAt);
    const attemptId = randomUUID();
    const pending = { status: "PENDING", attempt: state.attempt + 1, attemptId,
      leaseExpiresAt: new Date(startedAt.getTime() + config.timeoutMs + 10000), failureReason: null };
    const record = old ? await tx.aiExplanation.update({ where: { id: old.id }, data: pending })
      : await tx.aiExplanation.create({ data: { ...pending, submissionAnswerId: answer.id, source: config.source, generationVersion: config.version } });
    await tx.aiUsage.create({ data: { id: attemptId, explanationId: record.id, studentId, source: config.source,
      model: config.model, provider: config.provider, promptVersion: config.promptVersion, schemaVersion: config.schemaVersion,
      startedAt, outcome: "PENDING", reservedTokens: reserve, chargedTokens: reserve,
    } });
    return { state: view(record), claim: { id: record.id, attemptId, input, config, reserve } };
  });
  if (result.claim) void finish(result.claim).catch(() => {
    // Keep the pending lease recoverable. Do not log upstream payloads or identifiers.
    console.error("Could not persist explanation completion; its lease will expire.");
  });
  else if (result.state.status === "READY") console.info("Explanation cache read", { source: result.state.source });
  return result.state;
}
