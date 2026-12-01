import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureAdapter, gatewayAdapter, settings } from "./adapter.ts";
import { commandSchema, inputSchema, validateOutput, type ExplanationInput } from "./contracts.ts";

const input: ExplanationInput = {
  schemaVersion: "1", question: { type: "MULTIPLE_SELECT", prompt: "Which properties must a primary key have?", options: [
    { ref: "O1", text: "Values are unique" }, { ref: "O2", text: "Values cannot be NULL" }, { ref: "O3", text: "Values may repeat" },
  ] }, correctOptionRefs: ["O1", "O2"], selectedOptionRefs: ["O1", "O3"], outcome: "INCORRECT",
};
const runFixture = async (value = input) => {
  const result = await fixtureAdapter()(value, new AbortController().signal);
  if (result.kind !== "content") throw Error("Expected fixture");
  return validateOutput(result.content, value)!;
};
afterEach(() => vi.unstubAllGlobals());
describe("explanation contract", () => {
  it("recognizes both the extra and missing choice in the published-order primary-key example", async () => {
    expect(inputSchema.parse(input)).toEqual(input);
    const content = await runFixture();
    expect(content).toMatchObject({ missedOptionRefs: ["O2"], extraOptionRefs: ["O3"], needsTeacherReview: false, teacherReviewReason: null });
    expect(content.correctReasoning).toContain("non-NULL");
    expect(content.errorExplanation).toContain("Values may repeat");
  });
  it("teaches an unanswered question without inventing the student's reasoning", async () => {
    const skipped: ExplanationInput = { ...input, selectedOptionRefs: [], outcome: "UNANSWERED" };
    expect(inputSchema.safeParse(skipped).success).toBe(true);
    expect(await runFixture(skipped)).toMatchObject({ missedOptionRefs: ["O1", "O2"], extraOptionRefs: [], errorExplanation: "You left this question unanswered." });
  });
  it.each([
    { selectedOptionRefs: ["O1", "O2"] }, { selectedOptionRefs: [] }, { selectedOptionRefs: ["O3", "O1"] },
    { selectedOptionRefs: ["O67"] }, { selectedOptionRefs: ["O3", "O3"] }, { studentEmail: "x@example.test" },
    { question: { ...input.question, type: "SINGLE_CHOICE" } }, { correctOptionRefs: [] },
  ])("rejects invalid or identifying inputs %j", patch => {
    expect(inputSchema.safeParse({ ...input, ...patch }).success).toBe(false);
  });
  it("checks output size, shape, semantic refs, version and teacher-review consistency", async () => {
    const good = await runFixture();
    for (const patch of [
      { extraOptionRefs: ["O2"] }, { missedOptionRefs: ["O2", "O2"] }, { score: 1 },
      { needsTeacherReview: true }, { teacherReviewReason: "Ambiguous" }, { concept: "   " },
      { schemaVersion: 1 }, { reviewSuggestion: "x".repeat(481) },
    ]) expect(validateOutput({ ...good, ...patch }, input)).toBeNull();
    expect(validateOutput({ ...good, needsTeacherReview: true, teacherReviewReason: "Ambiguous" }, input)).not.toBeNull();
    expect(validateOutput(JSON.stringify(good), input)).toEqual(good);
    expect(validateOutput(JSON.stringify(good) + " extra", input)).toBeNull();
    expect(validateOutput("x".repeat(33 * 1024), input)).toBeNull();
  });
  it("only accepts explicit student actions and numbered retries", () => {
    expect(commandSchema.safeParse({ action: "generate", context: input }).success).toBe(false);
    expect(commandSchema.safeParse({ action: "retry", afterAttempt: 0 }).success).toBe(false);
    expect(commandSchema.safeParse({ action: "retry", afterAttempt: 1 }).success).toBe(true);
  });
});
describe("provider modes", () => {
  it("leaves blank configurations disabled and isolates fixture namespaces", () => {
    expect(settings({}).enabled).toBe(false);
    expect(settings({ AI_MODE: "live" }).enabled).toBe(false);
    expect(settings({ AI_MODE: "fixture" }).enabled).toBe(true);
    expect(settings({}).version).not.toBe(settings({ AI_MODE: "fixture" }).version);
  });
  it("supports ambiguity, refusal, timeout, invalid output and provider error fixtures", async () => {
    const signal = new AbortController().signal;
    for (const [scenario, reason] of [["timeout","TIMEOUT"],["refusal","REFUSAL"],["provider_error","PROVIDER_ERROR"]] as const)
      expect(await fixtureAdapter(scenario)(input, signal)).toMatchObject({ kind: "failure", reason });
    const ambiguous = await fixtureAdapter("ambiguous")(input, signal);
    const malformed = await fixtureAdapter("malformed")(input, signal);
    expect(ambiguous.kind === "content" && validateOutput(ambiguous.content, input)?.needsTeacherReview).toBe(true);
    expect(malformed.kind === "content" && validateOutput(malformed.content, input)).toBeNull();
  });
  it("maps gateway content, authentication, instructions and optional usage without adding identifiers", async () => {
    const content = await runFixture();
    const http = vi.fn().mockResolvedValue(Response.json({ content, usage: { inputTokens: 12 } }));
    vi.stubGlobal("fetch", http);
    const adapter = gatewayAdapter("https://model.invalid/generate", "test-value", "test-model", 1200);
    const result = await adapter(input, new AbortController().signal);
    expect(result).toMatchObject({ kind: "content", content, usage: { inputTokens: 12, outputTokens: null } });
    const [url, request] = http.mock.calls[0];
    expect(url).toBe("https://model.invalid/generate");
    expect(request.headers.Authorization).toBe("Bearer test-value");
    const body = JSON.parse(request.body);
    expect(body.input).toEqual(input);
    expect(Object.keys(body).sort()).toEqual(["input", "instructions", "maxOutputTokens", "model", "outputSchema"]);
  });
  it("handles refusal, corrupted and truncated gateway replies", async () => {
    const http = vi.fn();
    vi.stubGlobal("fetch", http);
    const adapter = gatewayAdapter("https://model.invalid", "", "model", 100);
    for (const [response, reason] of [
      [Response.json({ refused: true }), "REFUSAL"],
      [new Response("not JSON"), "INVALID_OUTPUT"],
      [Response.json({ content: {}, truncated: true }), "INVALID_OUTPUT"],
      [new Response("Unavailable", { status: 503 }), "PROVIDER_ERROR"],
      [new Response("x".repeat(150 * 1024)), "INVALID_OUTPUT"],
    ] as const) {
      http.mockResolvedValueOnce(response);
      expect(await adapter(input, new AbortController().signal)).toMatchObject({ kind: "failure", reason });
    }
  });
  it("maps Chat Completions requests, text, usage, truncation and refusals", async () => {
    const env = { AI_MODE: "live", AI_ADAPTER: "chat-completions-v1", AI_ENDPOINT_URL: "https://model.invalid/v1/chat/completions",
      AI_MODEL: "test", AI_API_KEY: "test-secret", AI_MAX_CALLS_PER_STUDENT_PER_HOUR: "10", AI_DAILY_TOKEN_BUDGET: "100000" };
    expect(settings({ ...env, AI_API_KEY: "" }).enabled).toBe(false);
    expect(settings({ ...env, AI_API_KEY: "", AI_ENDPOINT_URL: "http://localhost:8000/v1/chat/completions" }).enabled).toBe(true);
    const adapter = settings(env).adapter;
    const signal = new AbortController().signal;
    const good = await runFixture();
    const http = vi.fn();
    vi.stubGlobal("fetch", http);
    http.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(good) } }],
      usage: { prompt_tokens: 41, completion_tokens: 22 } }));
    const reply = await adapter(input, signal);
    expect(reply.kind === "content" && validateOutput(reply.content, input)).toEqual(good);
    expect(reply.usage).toEqual({ inputTokens: 41, outputTokens: 22 });
    const body = JSON.parse(http.mock.calls[0][1].body);
    expect(body).toMatchObject({ model: "test", response_format: { type: "json_object" }, max_completion_tokens: 1200 });
    expect(JSON.parse(body.messages[1].content)).toEqual(input);
    for (const [choice, expected] of [
      [{ finish_reason: "length", message: { content: JSON.stringify(good) } }, "INVALID_OUTPUT"],
      [{ finish_reason: "stop", message: { refusal: "refused" } }, "REFUSAL"],
      [{ finish_reason: "content_filter", message: {} }, "REFUSAL"],
    ] as const) {
      http.mockResolvedValueOnce(Response.json({ choices: [choice] }));
      expect(await adapter(input, signal)).toMatchObject({ kind: "failure", reason: expected });
    }
    expect(http).toHaveBeenCalledTimes(4);
  });
  it("sends reasoning effort only when configured, and keeps blank settings unchanged", async () => {
    const env = { AI_MODE: "live", AI_ADAPTER: "chat-completions-v1", AI_ENDPOINT_URL: "https://model.invalid/v1/chat/completions",
      AI_MODEL: "test", AI_API_KEY: "test-secret", AI_MAX_CALLS_PER_STUDENT_PER_HOUR: "10", AI_DAILY_TOKEN_BUDGET: "100000" };
    const blank = settings(env);
    expect(settings({ ...env, AI_REASONING_EFFORT: "  " }).version).toBe(blank.version);
    const low = settings({ ...env, AI_REASONING_EFFORT: "low" });
    expect(low.enabled).toBe(true);
    expect(low.version).not.toBe(blank.version);
    expect(settings({ ...env, AI_REASONING_EFFORT: "Low!" }).enabled).toBe(false);
    expect(settings({ AI_MODE: "fixture", AI_REASONING_EFFORT: "low" }).version).toBe(settings({ AI_MODE: "fixture" }).version);
    const good = await runFixture();
    const http = vi.fn().mockImplementation(async () => Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(good) } }] }));
    vi.stubGlobal("fetch", http);
    const signal = new AbortController().signal;
    await blank.adapter(input, signal);
    await low.adapter(input, signal);
    await settings({ ...env, AI_ADAPTER: "json-gateway-v1", AI_REASONING_EFFORT: "low" }).adapter(input, signal);
    const [blankBody, lowBody, gatewayBody] = http.mock.calls.map(([, request]) => JSON.parse(request.body));
    expect(blankBody).not.toHaveProperty("reasoning_effort");
    expect(lowBody.reasoning_effort).toBe("low");
    expect(gatewayBody).not.toHaveProperty("reasoning_effort");
  });
});
