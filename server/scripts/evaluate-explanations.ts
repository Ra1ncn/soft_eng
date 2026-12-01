import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { evaluationCases } from "../src/modules/explanations/evaluation-cases.ts";
import { settings } from "../src/modules/explanations/adapter.ts";

const args = process.argv.slice(2);
if (args.some(s => !["--preview","--retry-failed"].includes(s))) throw Error("Use --preview or --retry-failed.");
async function evaluate() {
  if (args.includes("--preview")) {
    for (const { id, category, input, reviewerOracle } of evaluationCases)
      console.log(id + " [" + category + "] " + input.question.prompt + "\n  Review: " + reviewerOracle);
    return;
  }
  const config = settings();
  if (!config.enabled || config.source !== "LIVE")
    throw Error("Live evaluation needs AI_MODE=live, the gateway endpoint and model, plus positive rate and budget limits. Use --preview to inspect the 20 cases offline.");
  const { prisma } = await import("../src/lib/prisma.ts");
  const { requestExplanation, getExplanation } = await import("../src/modules/explanations/service.ts");
  const { AppError } = await import("../src/lib/errors.ts");
  const dataset = createHash("sha256").update(JSON.stringify(evaluationCases)).digest("hex").slice(0,16);
  const prefix = "ai-eval-" + dataset;
  const studentId = prefix + "-student", teacherId = prefix + "-teacher";
  const quizId = prefix + "-quiz", submissionId = prefix + "-submission";
  try {
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(772135002::bigint)`;
      if (await tx.submission.findUnique({ where: { id: submissionId } })) return;
      for (const [id, role] of [[studentId,"STUDENT"],[teacherId,"TEACHER"]] as const) {
        await tx.user.create({ data: { id, email: id + "@evaluation.invalid", name: "Evaluation " + role.toLowerCase() + " " + dataset, role } });
      }
      // These synthetic records have no login, join code or membership in any real user's workspace.
      await tx.quiz.create({ data: { id: quizId, teacherId, state: "LEGACY_CLOSED", title: "AI quality evaluation " + dataset,
        questions: { create: evaluationCases.map(({ id, input }, position) => ({
          id: prefix + "-" + id, position, type: input.question.type, prompt: input.question.prompt,
          options: { create: input.question.options.map((o, index) => ({
            id: prefix + "-" + id + "-" + o.ref, position: index, text: o.text, isCorrect: input.correctOptionRefs.includes(o.ref),
          })) },
        })) },
      } });
      await tx.submission.create({ data: { id: submissionId, quizId, studentId, gradeStatus: "GRADED",
        earnedPoints: 0, possiblePoints: evaluationCases.length, gradingVersion: "exact-set-v1",
        answers: { create: evaluationCases.map(({id, input}) => ({ questionId: prefix + "-" + id, outcome: input.outcome,
          earnedPoints: 0, possiblePoints: 1, selectedOptions: { connect: input.selectedOptionRefs.map(ref => ({ id: prefix + "-" + id + "-" + ref })) },
        })) },
      } });
    }, { timeout: 30000 });
    const records = [];
    let observed = 0;
    for (const test of evaluationCases) {
      const questionId = prefix + "-" + test.id;
      const target = [studentId, submissionId, questionId] as const;
      let state = await getExplanation(...target, config);
      const cached = state.status === "READY";
      let blocked: string | null = null;
      try {
        if (state.status === "IDLE") state = await requestExplanation(...target, { action: "generate" }, config);
        else if (args.includes("--retry-failed") && state.status === "FAILED" && state.canRetry)
          state = await requestExplanation(...target, { action: "retry", afterAttempt: state.attempt }, config);
        while (state.status === "PENDING") {
          await delay(state.pollAfterMs);
          state = await getExplanation(...target, config);
        }
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        blocked = error.code;
      }
      const attempts = await prisma.aiUsage.findMany({
        where: { source: "LIVE", explanation: { generationVersion: config.version, submissionAnswer: { submissionId, questionId } } },
        select: { outcome: true, startedAt: true, finishedAt: true, inputTokens: true, outputTokens: true, chargedTokens: true },
        orderBy: { startedAt: "asc" },
      });
      observed += attempts.length;
      records.push({
        caseId: test.id, category: test.category, input: test.input, expectedReasoning: test.reviewerOracle,
        expectTeacherReview: test.category === "Ambiguity", status: state.status, blocked, cacheHit: cached,
        acceptedOutput: state.status === "READY" ? state.content : null,
        attempts: attempts.map(a => ({ ...a, latencyMs: a.finishedAt ? a.finishedAt.getTime() - a.startedAt.getTime() : null })),
        review: { reviewer: null, correctness: null, relevance: null, clarity: null, agreesWithKey: null,
          ambiguityHandled: null, notes: "", materialErrorDisposition: "" },
      });
      console.log(test.id + " " + (blocked || state.status) + (cached ? " (saved live output)" : ""));
    }
    if (observed === 0) throw Error("No live attempt was recorded. No evaluation report was written.");
    const generatedAt = new Date().toISOString();
    const dir = resolve("output", "ai-evaluation");
    const file = resolve(dir, generatedAt.replace(/[:.]/g, "-") + ".json");
    await mkdir(dir, { recursive: true });
    await writeFile(file, JSON.stringify({
      generatedAt, dataset, adapter: config.provider, model: config.model, promptVersion: config.promptVersion,
      schemaVersion: config.schemaVersion, generationVersion: config.version, caseCount: records.length,
      ready: records.filter(x => x.status === "READY").length,
      reviewInstructions: "Enter reviewer name and pass/fail for each criterion. Record the reason for material errors and their disposition. Null token counts mean unreported. Re-run with --retry-failed to explicitly retry eligible failures.",
      cases: records,
    }, null, 2) + "\n", { flag: "wx" });
    console.log("Review report written to " + file);
    if (records.some(x => x.status !== "READY")) process.exitCode = 1;
  } finally { await prisma.$disconnect(); }
}
await evaluate().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Evaluation failed.");
  process.exitCode = 1;
});
