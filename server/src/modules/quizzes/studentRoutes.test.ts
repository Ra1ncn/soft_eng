import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { quizzesRouter } from "./routes.ts";
import { routerApp } from "./routeTestSupport.ts";
const mocks = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), join: vi.fn() }));
vi.mock("../../auth/getCurrentUser.ts", async () => ({ requireRole: (await import("./routeTestSupport.ts")).testRole }));
vi.mock("../../lib/prisma.ts", () => ({ prisma: {
  quiz: { findMany: mocks.list, findFirst: mocks.detail }, quizParticipation: { createMany: mocks.join },
} }));
const app = routerApp(["/api/quizzes", quizzesRouter]);
const student = { "X-Test-Role": "STUDENT" };
const quiz = { id: "q", title: "Quiz", deadlineAt: null, _count: { questions: 1 },
  submissions: [{ id: "s", submittedAt: new Date("2026-12-01T18:00:00Z") }],
  questions: [{ id: "q1", prompt: "?", type: "SINGLE_CHOICE", options: [{ id: "o1", text: "A", isCorrect: true }] }],
};
const scope = { state: { in: ["PUBLISHED", "LEGACY_CLOSED"] }, participations: { some: { studentId: "student-demo" } } };
beforeEach(() => { vi.resetAllMocks(); mocks.list.mockResolvedValue([quiz]); mocks.detail.mockResolvedValue(quiz); });

describe("joined student quiz routes", () => {
  it("selects only the signed-in student's memberships and receipt", async () => {
    const response = await request(app).get("/api/quizzes").set(student);
    expect(response.body.quizzes[0]).toEqual({ id:"q", title:"Quiz", deadlineAt:null, questionCount:1, submittedAt:"2026-12-01T18:00:00.000Z", submissionId:"s" });
    expect(mocks.list.mock.calls[0][0].where).toEqual(scope);
    expect(mocks.list.mock.calls[0][0].select.submissions.where).toEqual({ studentId:"student-demo" });
  });
  it("omits keys on the student detail query and response", async () => {
    const response = await request(app).get("/api/quizzes/q").set(student);
    expect(response.status).toBe(200);
    expect(response.text).not.toContain("isCorrect");
    expect(response.body.questions[0].options[0]).toEqual({ id:"o1", text:"A" });
    const query = mocks.detail.mock.calls[0][0];
    expect(query.where).toEqual({ ...scope, id:"q" });
    expect(query.select.questions.orderBy).toEqual({ position:"asc" });
    expect(query.select.questions.select.options).toEqual({ orderBy:{position:"asc"}, select:{id:true,text:true} });
  });
  it("returns an empty list and hides inaccessible quiz details", async () => {
    mocks.list.mockResolvedValue([]); mocks.detail.mockResolvedValue(null);
    await request(app).get("/api/quizzes").set(student).expect(200,{quizzes:[]});
    await request(app).get("/api/quizzes/q").set(student).expect(404);
  });
  it("joins only a published quiz by normalized code; concurrent/repeat joins coalesce in the database", async () => {
    const response = await request(app).post("/api/quizzes/join").set(student).send({code:"  abc123 "});
    expect(response.body).toEqual({ quizId:"q", submissionId:"s" });
    expect(mocks.detail.mock.calls[0][0].where).toEqual({ state:"PUBLISHED", accessCode:"ABC123" });
    expect(mocks.join).toHaveBeenCalledWith({ data:[{ quizId:"q", studentId:"student-demo" }], skipDuplicates:true });
  });
  it("does not create membership for an unknown code", async () => {
    mocks.detail.mockResolvedValue(null);
    await request(app).post("/api/quizzes/join").set(student).send({code:"missing"}).expect(404);
    expect(mocks.join).not.toHaveBeenCalled();
  });
  it("rejects a teacher or a missing session", async () => {
    await request(app).get("/api/quizzes").set("X-Test-Role","TEACHER").expect(403);
    await request(app).get("/api/quizzes").expect(401);
    expect(mocks.list).not.toHaveBeenCalled();
  });
});
