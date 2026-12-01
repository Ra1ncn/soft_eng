import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { quizzesRouter, teacherQuizzesRouter } from "./routes.ts";
import { routerApp } from "./routeTestSupport.ts";

const mocks = vi.hoisted(() => ({
  create: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), findUniqueOrThrow: vi.fn(),
  updateMany: vi.fn(), update: vi.fn(), count: vi.fn(), deleteQuestions: vi.fn(), transaction: vi.fn(),
}));
vi.mock("../../auth/getCurrentUser.ts", async () => ({ requireRole: (await import("./routeTestSupport.ts")).testRole }));
vi.mock("../../lib/prisma.ts", () => ({ prisma: {
  quiz: { create: mocks.create, findFirst: mocks.findFirst, findMany: mocks.findMany }, $transaction: mocks.transaction,
} }));
const app = routerApp(["/api/quizzes", quizzesRouter], ["/api/teacher/quizzes", teacherQuizzesRouter]);
const deadline = "2026-12-01T18:00:00.000Z";
const questions = [{ prompt: "Pick one", type: "SINGLE_CHOICE", options: [
  { text: "A", isCorrect: true }, { text: "B", isCorrect: false },
] }];
const quiz = { id: "q", state: "DRAFT", title: "Quiz", revision: 1, questions, deadlineAt: new Date(deadline), accessCode: null };
const published = { id: "q", state: "PUBLISHED", revision: 2, accessCode: "ABC", deadlineAt: new Date(deadline), publishedAt: new Date(deadline) };
const teacher = { "X-Test-Role": "TEACHER" };
const publish = () => request(app).post("/api/teacher/quizzes/q/publish").set(teacher).send({ revision: 1 });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.transaction.mockImplementation(fn => fn({
    quiz: {
      findFirst: mocks.findFirst, count: mocks.count, updateMany: mocks.updateMany, update: mocks.update,
      findUniqueOrThrow: mocks.findUniqueOrThrow,
    },
    question: { deleteMany: mocks.deleteQuestions },
  }));
  mocks.findFirst.mockResolvedValue(quiz);
  mocks.create.mockResolvedValue(quiz);
  mocks.update.mockResolvedValue(quiz);
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.findUniqueOrThrow.mockResolvedValue(published);
});

describe("teacher quizzes", () => {
  it("saves an incomplete ordered draft owned by the signed-in teacher", async () => {
    const response = await request(app).post("/api/quizzes").set(teacher).send({
      title: "  ", questions: [{ prompt: " New prompt ", type: "SINGLE_CHOICE", options: [] }],
    });
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ id: "q", state: "DRAFT", shareUrl: null });
    expect(mocks.create.mock.calls[0][0].data).toEqual({
      teacherId: "teacher-demo", title: "", deadlineAt: null,
      questions: { create: [{ prompt: "New prompt", type: "SINGLE_CHOICE", position: 0, options: { create: [] } }] },
    });
  });
  it("preserves question and option order and server-held keys", async () => {
    await request(app).post("/api/quizzes").set(teacher).send({ title: "Quiz", questions, deadlineAt: deadline });
    expect(mocks.create.mock.calls[0][0].data.questions.create[0].options.create).toEqual([
      { position: 0, text: "A", isCorrect: true }, { position: 1, text: "B", isCorrect: false },
    ]);
  });
  it.each([
    { title: "Quiz", questions, teacherId: "forged" },
    { title: "Quiz", questions: [{ ...questions[0], position: 11 }] },
    { title: "Quiz", questions, deadlineAt: "invalid" },
  ])("rejects malformed or forged draft fields", async body => {
    expect((await request(app).post("/api/quizzes").set(teacher).send(body)).status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("checks role before parsing input", async () => {
    expect((await request(app).post("/api/quizzes").set("X-Test-Role", "STUDENT").send({})).status).toBe(403);
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("filters list and detail by teacher", async () => {
    mocks.findMany.mockResolvedValue([]);
    await request(app).get("/api/teacher/quizzes").set(teacher).expect(200);
    expect(mocks.findMany.mock.calls[0][0].where).toEqual({ teacherId: "teacher-demo" });
    mocks.findFirst.mockResolvedValue(null);
    await request(app).get("/api/teacher/quizzes/other").set(teacher).expect(404);
    expect(mocks.findFirst.mock.calls[0][0].where).toEqual({ id: "other", teacherId: "teacher-demo" });
  });
  it("replaces draft contents only after winning the revision check", async () => {
    await request(app).put("/api/teacher/quizzes/q").set(teacher).send({ title: "Edited", questions, deadlineAt: deadline, revision: 1 }).expect(200);
    expect(mocks.updateMany.mock.calls[0][0].where).toEqual({ id: "q", teacherId: "teacher-demo", state: "DRAFT", revision: 1 });
    expect(mocks.deleteQuestions).toHaveBeenCalledWith({ where: { quizId: "q" } });
  });
  it.each([[1,409], [0,404]])("leaves a stale or inaccessible draft intact (ownership %i)", async (owned, status) => {
    mocks.updateMany.mockResolvedValue({ count: 0 }); mocks.count.mockResolvedValue(owned);
    await request(app).put("/api/teacher/quizzes/q").set(teacher).send({ title: "", questions: [], deadlineAt: null, revision: 1 }).expect(status);
    expect(mocks.deleteQuestions).not.toHaveBeenCalled();
  });
  it.each([
    [{ title: " " }, "title"], [{ deadlineAt: null }, "deadlineAt"], [{ questions: [] }, "questions"],
    [{ questions: [{ ...questions[0], prompt: " " }] }, "questions.0.prompt"],
    [{ questions: [{ ...questions[0], options: [] }] }, "questions.0.options"],
    [{ questions: [{ ...questions[0], options: [{ text:" ", isCorrect:true }, { text:"B", isCorrect:false }] }] }, "questions.0.options.0.text"],
    [{ questions: [{ ...questions[0], options: [{ text:"A", isCorrect:true }, { text:"B", isCorrect:true }] }] }, "questions.0.options"],
    [{ questions: [{ ...questions[0], type:"MULTIPLE_SELECT", options: [{ text:"A", isCorrect:false }, { text:"B", isCorrect:false }] }] }, "questions.0.options"],
  ] as const)("blocks publication with a field error for %s", async (bad, path) => {
    mocks.findFirst.mockResolvedValue({ ...quiz, ...bad });
    const response = await publish();
    expect(response.status).toBe(400);
    expect(response.body.error.fields[path]).toBeTruthy();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });
  it("publishes once with a share code, then reuses the original code", async () => {
    const first = await publish(); expect(first.status).toBe(200); expect(first.body.shareUrl).toBe("/join/ABC");
    mocks.findFirst.mockResolvedValue({ ...quiz, ...published });
    expect((await publish()).body).toEqual(first.body);
    expect(mocks.updateMany).toHaveBeenCalledOnce();
  });
  it("exposes only the owning teacher's result roster", async () => {
    mocks.findFirst.mockResolvedValue({ id: "q", title: "Quiz", submissions: [] });
    const response = await request(app).get("/api/teacher/quizzes/q/results").set(teacher);
    expect(response.body).toEqual({ quizId:"q", title:"Quiz", submissions:[] });
    expect(mocks.findFirst.mock.calls[0][0].where).toEqual({ id:"q", teacherId:"teacher-demo" });
  });
});
