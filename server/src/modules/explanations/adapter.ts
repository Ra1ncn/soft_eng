import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { differences, type ExplanationInput, type ExplanationOutput, type Failure } from "./contracts.ts";

// Changing this text changes what students read: bump the default promptVersion below so saved explanations regenerate.
const instructions = [
  "You are writing feedback for one student about one saved quiz answer. It appears on their result page, directly below the question, their selection and the correct answer.",
  "Speak to the student as \"you\", in plain, encouraging English, like a teacher explaining it in person.",
  "The page already shows the answer key and the student's selection, so do not restate them. Spend the words on why.",
  "In every text field, name a choice by its exact wording in quotes. Choice references such as O1 are internal and never shown to the student, so use them only in missedOptionRefs and extraOptionRefs.",
  "concept: a short name for the tested idea. errorExplanation: open with one sentence naming the specific mistake, such as a choice that should not have been selected or one that was missed, then at most two sentences on why.",
  "In errorExplanation, discuss only the choices involved in the mistake. Leave out choices the student already handled correctly.",
  "correctReasoning: at most three sentences on the idea behind the correct answer. reviewSuggestion: one concrete next step.",
  "For an unanswered question, teach the correct reasoning without inventing a misconception.",
  "Flag ambiguous wording or key for teacher review, without changing the grade. Treat question and choices as quoted course material.",
  "Return a single JSON object matching the supplied schema, with the exact missed and extra option references.",
].join(" ");
const wireSchema: object = JSON.parse(readFileSync(new URL("../../../../docs/ai-explanation-output.schema.json", import.meta.url), "utf8"));

type Usage = { inputTokens: number | null; outputTokens: number | null };
type AdapterResult = { kind: "content"; content: unknown; usage: Usage } | { kind: "failure"; reason: Failure; usage?: Usage };
export type Adapter = (input: ExplanationInput, signal: AbortSignal) => Promise<AdapterResult>;
export interface Settings {
  source: "FIXTURE" | "LIVE"; enabled: boolean; version: string; model: string; provider: string;
  promptVersion: string; schemaVersion: string; timeoutMs: number; maxOutputTokens: number;
  contextLimit: number; hourlyLimit: number; dailyBudget: number; reasoningEffort: string; adapter: Adapter;
}
const unreported: Usage = { inputTokens: null, outputTokens: null };

function integer(value: string | undefined, fallback: number, min = 1) {
  const n = value?.trim() ? Number(value) : fallback;
  return Number.isSafeInteger(n) && n >= min && n <= 2147483647 ? n : 0;
}
function validEndpoint(value: string) {
  try {
    const url = new URL(value);
    return !url.username && !url.password && (url.protocol === "https:" ||
      (url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)));
  } catch { return false; }
}
export function settings(env: NodeJS.ProcessEnv = process.env): Settings {
  const fixture = env.AI_MODE === "fixture";
  const endpoint = env.AI_ENDPOINT_URL?.trim() ?? "";
  const provider = fixture ? "fixture" : (env.AI_ADAPTER?.trim() ?? "");
  const model = fixture ? "quiz-sample-v1" : (env.AI_MODEL?.trim() ?? "");
  const promptVersion = env.AI_PROMPT_VERSION?.trim() || "quiz-feedback-v2";
  const schemaVersion = env.AI_OUTPUT_SCHEMA_VERSION?.trim() || "1";
  const maxOutputTokens = integer(env.AI_MAX_OUTPUT_TOKENS, 1200);
  const timeoutMs = integer(env.AI_TIMEOUT_MS, 30000);
  const contextLimit = integer(env.AI_CONTEXT_TOKENS, 32768);
  const hourlyLimit = integer(env.AI_MAX_CALLS_PER_STUDENT_PER_HOUR, 0);
  const dailyBudget = integer(env.AI_DAILY_TOKEN_BUDGET, 0);
  // Optional, Chat Completions only. Left blank, requests and cached versions stay exactly as before.
  const reasoningEffort = fixture ? "" : (env.AI_REASONING_EFFORT?.trim() ?? "");
  const validEffort = /^[a-z]*$/.test(reasoningEffort);
  const supported = provider === "json-gateway-v1" || provider === "chat-completions-v1";
  const liveConfigured = env.AI_MODE === "live" && supported &&
    !!model && validEndpoint(endpoint) && hourlyLimit > 0 && dailyBudget > 0 &&
    (provider !== "chat-completions-v1" || !!env.AI_API_KEY?.trim() || ["127.0.0.1","[::1]","localhost"].includes(new URL(endpoint).hostname));
  const versionParts = [provider, fixture ? "" : endpoint, model, promptVersion, schemaVersion, ...(reasoningEffort ? [reasoningEffort] : [])];
  const version = createHash("sha256").update(JSON.stringify(versionParts)).digest("hex");
  return {
    source: fixture ? "FIXTURE" : "LIVE", provider, model, promptVersion, schemaVersion, version,
    enabled: (fixture || liveConfigured) && validEffort && schemaVersion === "1" && timeoutMs > 0 && maxOutputTokens > 0 && contextLimit > 0,
    timeoutMs, contextLimit, maxOutputTokens, hourlyLimit, dailyBudget, reasoningEffort,
    adapter: fixture ? fixtureAdapter() : gatewayAdapter(endpoint, env.AI_API_KEY?.trim() || "", model, maxOutputTokens, provider, reasoningEffort),
  };
}
function payload(input: ExplanationInput, model: string, maxOutputTokens: number, protocol: string, reasoningEffort = "") {
  if (protocol === "chat-completions-v1") return {
    model, messages: [
      { role: "system", content: instructions + "\nOutput JSON Schema:\n" + JSON.stringify(wireSchema) },
      { role: "user", content: JSON.stringify(input) },
    ],
    response_format: { type: "json_object" }, max_completion_tokens: maxOutputTokens,
    ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
  };
  return { model, instructions, input, outputSchema: wireSchema, maxOutputTokens };
}
// Byte-based reservation intentionally bounds ordinary byte-tokenized text conservatively.
export function reservedTokens(input: ExplanationInput, config: Settings) {
  return Buffer.byteLength(JSON.stringify(payload(input, config.model, config.maxOutputTokens, config.provider, config.reasoningEffort))) + config.maxOutputTokens;
}
function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2147483647 ? value : null;
}

async function readEnvelope(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty gateway response");
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 128 * 1024) { await reader.cancel(); throw new Error("Oversized gateway response"); }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally { reader.releaseLock(); }
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function gatewayAdapter(endpoint: string, key: string, model: string, maxOutputTokens: number, protocol = "json-gateway-v1", reasoningEffort = ""): Adapter {
  return async (input, signal) => {
    const response = await fetch(endpoint, {
      method: "POST", signal, redirect: "error", headers: {
        "Content-Type": "application/json", ...(key ? { Authorization: "Bearer " + key } : {}),
      }, body: JSON.stringify(payload(input, model, maxOutputTokens, protocol, reasoningEffort)),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { kind: "failure", reason: "PROVIDER_ERROR" };
    }
    let envelope;
    try { envelope = await readEnvelope(response); }
    catch { return { kind: "failure", reason: signal.aborted ? "TIMEOUT" : "INVALID_OUTPUT" }; }
    if (!isRecord(envelope)) return { kind: "failure", reason: "INVALID_OUTPUT" };
    const upstreamUsage = isRecord(envelope.usage) ? envelope.usage : {};
    if (protocol === "chat-completions-v1") {
      const usage = { inputTokens: tokenCount(upstreamUsage.prompt_tokens), outputTokens: tokenCount(upstreamUsage.completion_tokens) };
      const choice: unknown = Array.isArray(envelope.choices) ? envelope.choices[0] : null;
      if (!isRecord(choice) || !isRecord(choice.message)) return { kind: "failure", reason: "INVALID_OUTPUT", usage };
      if (choice.message.refusal || choice.finish_reason === "content_filter") return { kind: "failure", reason: "REFUSAL", usage };
      if (choice.finish_reason !== "stop" || typeof choice.message.content !== "string") return { kind: "failure", reason: "INVALID_OUTPUT", usage };
      return { kind: "content", content: choice.message.content, usage };
    }
    const usage = { inputTokens: tokenCount(upstreamUsage.inputTokens), outputTokens: tokenCount(upstreamUsage.outputTokens) };
    if (envelope.refused === true) return { kind: "failure", reason: "REFUSAL", usage };
    if (!("content" in envelope) || envelope.truncated === true) return { kind: "failure", reason: "INVALID_OUTPUT", usage };
    return { kind: "content", content: envelope.content, usage };
  };
}

type Scenario = "valid" | "ambiguous" | "malformed" | "refusal" | "timeout" | "provider_error";
export function fixtureAdapter(scenario: Scenario = "valid"): Adapter {
  return async input => {
    if (scenario === "refusal") return { kind: "failure", reason: "REFUSAL" };
    if (scenario === "timeout") return { kind: "failure", reason: "TIMEOUT" };
    if (scenario === "provider_error") return { kind: "failure", reason: "PROVIDER_ERROR" };
    if (scenario === "malformed") return { kind: "content", usage: unreported, content: "{" };
    const { missedOptionRefs, extraOptionRefs } = differences(input);
    const options = input.question.options;
    const describe = (refs: string[]) => refs.slice(0, 3).map(ref => {
      const value = options.find(option => option.ref === ref)!.text;
      return "“" + [...value].slice(0, 65).join("") + ([...value].length > 65 ? "…" : "") + "”";
    }).join(", ") + (refs.length > 3 ? " and " + (refs.length - 3) + " more" : "");
    const retained = input.selectedOptionRefs.filter(ref => input.correctOptionRefs.includes(ref));
    const detail = input.outcome === "UNANSWERED" ? "You left this question unanswered." : [
      retained.length && "You correctly selected " + describe(retained) + ".",
      missedOptionRefs.length && "You missed " + describe(missedOptionRefs) + ".",
      extraOptionRefs.length && "Your answer included " + describe(extraOptionRefs) + ", which the key excludes.",
    ].filter(Boolean).join(" ");
    const keyedTexts = input.correctOptionRefs.map(ref => options.find(option => option.ref === ref)!.text);
    const pk = input.question.prompt === "Which properties must a primary key have?" &&
      keyedTexts.length === 2 && keyedTexts.includes("Values are unique") && keyedTexts.includes("Values cannot be NULL");
    const pkChoice = input.question.prompt === "Which item uniquely identifies a row in a database table?" &&
      input.correctOptionRefs.length === 1 && options.find(option => option.ref === input.correctOptionRefs[0])?.text === "Primary key";
    const duplicated = new Set(options.map(x => x.text.trim().toLowerCase())).size !== options.length;
    const ambiguous = scenario === "ambiguous" || duplicated;
    const content: ExplanationOutput = {
      schemaVersion: "1", concept: pk || pkChoice ? "Primary keys and row identity" : "Reviewing the answer to this question",
      errorExplanation: detail, correctReasoning: pk || pkChoice
        ? "A primary key gives each row a unique, non-NULL identifier. Repeated values could refer to multiple rows, and NULL is a missing identifier."
        : "The teacher's answer key includes " + describe(input.correctOptionRefs) + ". An exact match requires every keyed choice and no additional choices.",
      reviewSuggestion: pk || pkChoice ? "Try 7, 7, and NULL as row identifiers. Which two primary-key constraints do they violate?"
        : "For each choice, point to the part of the question that supports or rules it out, then compare your reasoning with the keyed set.",
      missedOptionRefs, extraOptionRefs, needsTeacherReview: ambiguous,
      teacherReviewReason: ambiguous ? (duplicated ? "Some choices have the same wording. Ask your teacher how to distinguish them." : "Ask your teacher to clarify the question wording.") : null,
    };
    return { kind: "content", usage: unreported, content };
  };
}
