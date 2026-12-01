import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import EmbeddedPostgres from "embedded-postgres";
import express from "express";
import request from "supertest";
import { fixtureAdapter, settings, type Settings } from "../src/modules/explanations/adapter.ts";
import { inputSchema } from "../src/modules/explanations/contracts.ts";

async function freePort() {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => { probe.once("error", reject); probe.listen(0, "127.0.0.1", resolve); });
  const address = probe.address();
  assert(address && typeof address !== "string");
  await new Promise<void>((resolve, reject) => probe.close(err => err ? reject(err) : resolve()));
  return address.port;
}
const port = await freePort();
const temp = await mkdtemp(join(tmpdir(), "quiz-explanation-check-"));
const password = randomBytes(20).toString("hex");
const db = new EmbeddedPostgres({ databaseDir: temp, user: "quiztest", password, port, persistent: false,
  postgresFlags: ["-h", "127.0.0.1", "-k", temp], autoRehydrateSymlinks: true,
  onLog() {}, onError() {},
});
// Exercise the report writer against a local simulated transport. The temporary cluster and reports
// are removed together. This is an integration check and does not evaluate an actual model.
async function verifyEvaluationRunner() {
  const gateway = express();
  gateway.use(express.json());
  let calls = 0;
  gateway.post("/v1/chat/completions", async (req, res) => {
    assert.equal(req.body.model, "loopback-evaluation-test");
    const input = inputSchema.parse(JSON.parse(req.body.messages[1].content));
    const result = await fixtureAdapter()(input, new AbortController().signal);
    assert.equal(result.kind, "content");
    calls++;
    res.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(result.content) } }],
      usage: { prompt_tokens: 111, completion_tokens: 22 } });
  });
  const server = gateway.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve,reject) => { server.once("listening", resolve); server.once("error",reject); });
    const address = server.address();
    assert(address && typeof address === "object");
    const run = () => promisify(execFile)(process.execPath, ["--import", import.meta.resolve("tsx"),
      fileURLToPath(new URL("evaluate-explanations.ts", import.meta.url))], {
      cwd: temp, env: { ...process.env, AI_MODE: "live", AI_ADAPTER: "chat-completions-v1",
        AI_MODEL: "loopback-evaluation-test", AI_API_KEY: "", AI_ENDPOINT_URL: "http://127.0.0.1:" + address.port + "/v1/chat/completions",
        AI_MAX_CALLS_PER_STUDENT_PER_HOUR: "25", AI_DAILY_TOKEN_BUDGET: "1000000" },
    });
    await run();
    assert.equal(calls, 20);
    const dir = join(temp, "output", "ai-evaluation");
    const [filename] = await readdir(dir);
    const report = JSON.parse(await readFile(join(dir,filename), "utf8"));
    assert.equal(report.ready,20);
    assert.equal(report.cases[0].attempts[0].inputTokens,111);
    assert.equal(report.cases[0].review.correctness,null);
    await run();
    assert.equal(calls,20);
  } finally { await new Promise<void>((resolve,reject) => server.close(error => error ? reject(error) : resolve())); }
}
async function verify() {
  const sql = db.getPgClient("postgres", "127.0.0.1");
  await sql.connect();
  try {
    const migrations = new URL("../prisma/migrations/", import.meta.url);
    for (const directory of (await readdir(migrations, { withFileTypes: true })).filter(entry => entry.isDirectory()).sort((a,b) => a.name.localeCompare(b.name)))
      await sql.query(await readFile(new URL(directory.name + "/migration.sql", migrations), "utf8"));
  } finally { await sql.end(); }
  process.env.DATABASE_URL = "postgresql://quiztest:" + password + "@127.0.0.1:" + port + "/postgres";
  process.env.AI_MODE = "fixture";
  delete process.env.AI_PROMPT_VERSION;
  delete process.env.AI_OUTPUT_SCHEMA_VERSION;
  const { prisma } = await import("../src/lib/prisma.ts");
  try {
    const { requestExplanation, getExplanation } = await import("../src/modules/explanations/service.ts");
    const { explanationRouter } = await import("../src/modules/explanations/routes.ts");
    const { protectWrites } = await import("../src/auth/getCurrentUser.ts");
    const { errorHandler } = await import("../src/lib/errors.ts");
    const student = await prisma.user.create({ data: { name: "Fixture Student", email: "sample@example.test", role: "STUDENT" } });
    const teacher = await prisma.user.create({ data: { name: "Fixture Teacher", email: "teacher@example.test", role: "TEACHER" } });
    const quiz = await prisma.quiz.create({ data: { title: "Verification", teacherId: teacher.id, state: "PUBLISHED",
      questions: { create: { position: 0, type: "SINGLE_CHOICE", prompt: "Which value is even?",
        options: { create: [{ position: 0, text: "Two", isCorrect: true }, { position: 1, text: "Five", isCorrect: false }] } } },
    }, include: { questions: { include: { options: { orderBy: { position: "asc" } } } } } });
    const question = quiz.questions[0];
    const submission = await prisma.submission.create({ data: { quizId: quiz.id, studentId: student.id, gradeStatus: "GRADED",
      earnedPoints: 0, possiblePoints: 1, answers: { create: { questionId: question.id, outcome: "INCORRECT",
        earnedPoints: 0, possiblePoints: 1, selectedOptions: { connect: { id: question.options[1].id } } } },
    }, include: { answers: true } });
    const ids = [student.id, submission.id, question.id] as const;
    const terminal = async (config: Settings) => {
      for (let i = 0; i < 100; i++) {
        const state = await getExplanation(...ids, config);
        if (state.status !== "PENDING") return state;
        await delay(20);
      }
      throw Error("Explanation stuck in pending state");
    };
    const raw = randomBytes(32).toString("base64url");
    const csrf = "test-csrf";
    await prisma.session.create({ data: { id: createHash("sha256").update(raw).digest("hex"), userId: student.id,
      csrfToken: csrf, expiresAt: new Date(Date.now() + 3600000) } });
    const app = express();
    app.use(express.json());
    app.use("/api", protectWrites);
    app.use("/api/submissions/:submissionId/questions/:questionId/explanation", explanationRouter);
    app.use(errorHandler);
    const url = "/api/submissions/" + submission.id + "/questions/" + question.id + "/explanation";
    const cookie = "quiz_session=" + raw;
    const cmd = { action: "generate" } as const;
    await request(app).get(url).expect(401);
    await request(app).post(url).set("Cookie", cookie).send(cmd).expect(403);
    await request(app).get(url).set("Cookie", cookie).expect(200, { status: "IDLE", attempt: 0 });
    await request(app).post(url).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ ...cmd, score: 1 }).expect(400);
    await request(app).post(url).set("Cookie", cookie).set("X-CSRF-Token", csrf).send(cmd).expect(202);
    const base = settings();
    assert.equal((await terminal(base)).status, "READY");
    assert.equal((await request(app).get(url).set("Cookie", cookie)).body.source, "FIXTURE");
    await request(app).post(url).set("Cookie", cookie).set("X-CSRF-Token", csrf).send(cmd).expect(200);
    assert.equal(await prisma.aiUsage.count(), 1);
    await assert.rejects(getExplanation("another-student", submission.id, question.id, base), { code: "NOT_FOUND" });
    await assert.rejects(requestExplanation(...ids, cmd, settings({})), { code: "AI_NOT_CONFIGURED" });
    const config = (label: string) => settings({ AI_MODE: "fixture", AI_PROMPT_VERSION: label });
    const concurrent = config("concurrency");
    await Promise.all(Array.from({length: 8}, () => requestExplanation(...ids, cmd, concurrent)));
    assert.equal((await terminal(concurrent)).attempt, 1);
    assert.equal(await prisma.aiUsage.count({ where: { promptVersion: "concurrency" } }), 1);

    const fail = config("retry");
    fail.adapter = fixtureAdapter("refusal");
    await requestExplanation(...ids, cmd, fail);
    assert.deepEqual(await terminal(fail), { status: "FAILED", attempt: 1, reason: "REFUSAL", canRetry: true });
    fail.adapter = fixtureAdapter("timeout");
    await requestExplanation(...ids, { action: "retry", afterAttempt: 1 }, fail);
    assert.deepEqual(await terminal(fail), { status: "FAILED", attempt: 2, reason: "TIMEOUT", canRetry: true });
    await requestExplanation(...ids, { action: "retry", afterAttempt: 1 }, fail);
    fail.adapter = fixtureAdapter("malformed");
    await requestExplanation(...ids, { action: "retry", afterAttempt: 2 }, fail);
    assert.deepEqual(await terminal(fail), { status: "FAILED", attempt: 3, reason: "INVALID_OUTPUT", canRetry: false });
    await requestExplanation(...ids, { action: "retry", afterAttempt: 3 }, fail);
    assert.equal(await prisma.aiUsage.count({ where: { promptVersion: "retry" } }), 3);

    const stale = config("stale-worker");
    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    stale.adapter = async (input, signal) => { await gate; return fixtureAdapter("refusal")(input, signal); };
    await requestExplanation(...ids, cmd, stale);
    await prisma.aiExplanation.updateMany({ where: { generationVersion: stale.version }, data: { leaseExpiresAt: new Date(0) } });
    assert.deepEqual(await getExplanation(...ids, stale), { status: "FAILED", attempt: 1, reason: "TIMEOUT", canRetry: true });
    stale.adapter = fixtureAdapter();
    await requestExplanation(...ids, { action: "retry", afterAttempt: 1 }, stale);
    assert.equal((await terminal(stale)).status, "READY");
    resume();
    await delay(50);
    assert.equal((await terminal(stale)).status, "READY");

    // Simulate a live transport with deterministic content in this isolated cluster; no external calls.
    const bounded: Settings = { ...config("quota"), source: "LIVE", provider: "local-test", model: "test",
      dailyBudget: 1, hourlyLimit: 1 };
    await assert.rejects(requestExplanation(...ids, cmd, bounded), { code: "AI_LIMIT_REACHED" });
    assert.equal(await prisma.aiUsage.count({ where: { source: "LIVE" } }), 0);
    bounded.dailyBudget = 100000;
    await requestExplanation(...ids, cmd, bounded);
    assert.equal((await terminal(bounded)).status, "READY");
    await assert.rejects(requestExplanation(...ids, cmd, { ...bounded, version: "other-live" }), { code: "AI_LIMIT_REACHED" });
    assert.equal((await getExplanation(...ids, settings({}))).status, "READY");

    await prisma.question.update({ where: { id: question.id }, data: { prompt: "Select an answer for sample@example.test" } });
    await assert.rejects(requestExplanation(...ids, cmd, config("privacy")), { code: "AI_CONTEXT_UNSUPPORTED" });
    assert.equal(await prisma.aiUsage.count({ where: { promptVersion: "privacy" } }), 0);
    await prisma.submissionAnswer.update({ where: { id: submission.answers[0].id }, data: { outcome: "CORRECT" } });
    await assert.rejects(requestExplanation(...ids, cmd, base), { code: "CONFLICT" });
    const stored = await prisma.submission.findUniqueOrThrow({ where: {id: submission.id} });
    assert.equal(stored.earnedPoints, 0);
    assert.equal(stored.submittedAt.getTime(), submission.submittedAt.getTime());
    await verifyEvaluationRunner();
    console.log("Explanation checks passed: authenticated HTTP, fixtures, isolation, coalescing, bounded retries, expired leases, quotas, privacy and grade preservation.");
    console.log("Evaluation handoff passed: 20 locally simulated Chat Completions responses, persisted report fields, zero additional calls on repeat.");
  } finally { await prisma.$disconnect(); }
}
await db.initialise();
try { await db.start(); await verify(); } finally { await db.stop(); }
