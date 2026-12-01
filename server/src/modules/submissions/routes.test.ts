import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routerApp } from "../quizzes/routeTestSupport.ts";
import { resultsRouter, submissionsRouter } from "./routes.ts";
import { gradeSelection, submissionLateness } from "./grading.ts";
import { SubmitResponse } from "@quiz/shared";
import { Prisma } from "../../generated/prisma/client.ts";

const mocks = vi.hoisted(() => ({
  result: vi.fn(), quiz: vi.fn(), existing: vi.fn(), create: vi.fn(),
  transaction: vi.fn(), winner: vi.fn(),
}));
vi.mock("../../lib/prisma.ts", () => ({ prisma: {
  $transaction: mocks.transaction,
  submission: { findUnique: mocks.winner, findFirst: mocks.result },
} }));
vi.mock("../../auth/getCurrentUser.ts", async () => ({ requireRole: (await import("../quizzes/routeTestSupport.ts")).testRole }));
const app = routerApp(["/api/quizzes/:quizId/submissions",submissionsRouter],["/api/submissions",resultsRouter]);

const receipt = { id: "submission-1", submittedAt: new Date("2026-11-04T18:00:00.000Z") };
const body = { answers: [
  { questionId: "q1", optionIds: ["o1"] },
  { questionId: "q2", optionIds: ["o3", "o4"] },
] };
const post = (payload: object = body, role: string | undefined = "STUDENT") => {
  const call = request(app).post("/api/quizzes/quiz-demo/submissions");
  if (role !== undefined) call.set("X-Test-Role", role);
  return call.send(payload);
};
const conflict = (meta: Record<string, unknown>) => new Prisma.PrismaClientKnownRequestError(
  "unique constraint", { code: "P2002", clientVersion: "7.10.1", meta },
);

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.quiz.mockResolvedValue({ state: "PUBLISHED", deadlineAt: new Date("2000-01-01Z"), questions: [
    { id: "q1", type: "SINGLE_CHOICE", options: [{ id: "o1", isCorrect:true }, { id: "o2", isCorrect:false }] },
    { id: "q2", type: "MULTIPLE_SELECT", options: [{ id: "o3", isCorrect:true }, { id: "o4", isCorrect:true }] },
  ] });
  mocks.existing.mockResolvedValue(null);
  mocks.create.mockResolvedValue(receipt);
  mocks.winner.mockResolvedValue(receipt);
  mocks.transaction.mockImplementation(async (operation) => operation({
    quiz: { findFirst: mocks.quiz },
    submission: { findUnique: mocks.existing, create: mocks.create },
  }));
});
afterEach(() => vi.restoreAllMocks());

describe("POST /api/quizzes/:quizId/submissions", () => {
  it("saves single/multiple selections in a transaction and returns the C receipt", async () => {
    const response = await post(body);
    expect(response.status).toBe(201);
    expect(response.body).toEqual({ submissionId: receipt.id, submittedAt: receipt.submittedAt.toISOString() });
    expect(SubmitResponse.safeParse(response.body).success).toBe(true);
    expect(mocks.transaction).toHaveBeenCalledOnce();
    expect(mocks.quiz.mock.calls[0]![0].where).toMatchObject({ id: "quiz-demo", participations:{some:{studentId:"student-demo"}} });
    expect(mocks.create.mock.calls[0]![0].data).toMatchObject({
      quizId: "quiz-demo", studentId: "student-demo", earnedPoints:2, possiblePoints:2, lateness:"LATE", gradeStatus:"GRADED", answers: { create: [
        { questionId: "q1", selectedOptions: { connect: [{ id: "o1" }] } },
        { questionId: "q2", selectedOptions: { connect: [{ id: "o3" }, { id: "o4" }] } },
      ] },
    });
  });

  it.each([
    { answers: [] },
    { answers: [{ questionId: "q1", optionIds: [] }] },
  ])("persists every unanswered question for %j", async (payload) => {
    expect((await post(payload)).status).toBe(201);
    expect(mocks.create.mock.calls[0]![0].data.answers.create).toEqual([
      { questionId: "q1", outcome:"UNANSWERED",earnedPoints:0,possiblePoints:1, selectedOptions: { connect: [] } },
      { questionId: "q2", outcome:"UNANSWERED",earnedPoints:0,possiblePoints:1, selectedOptions: { connect: [] } },
    ]);
  });

  it("fills omitted questions without dropping supplied selections", async () => {
    expect((await post({ answers: [body.answers[0]] })).status).toBe(201);
    expect(mocks.create.mock.calls[0]![0].data.answers.create[1]).toEqual({
      questionId: "q2", outcome:"UNANSWERED",earnedPoints:0,possiblePoints:1, selectedOptions: { connect: [] },
    });
  });

  it.each(["", "ADMIN", "student", "TEACHER"])("rejects identity %s before opening a transaction", async (role) => {
    expect((await post({}, role)).status).toBe(role === "TEACHER" ? 403 : 401);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("rejects missing identity", async () => {
    expect((await request(app).post("/api/quizzes/quiz-demo/submissions").send(body)).status).toBe(401);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it.each([
    [{}, "answers"],
    [{ answers: [{ questionId: " ", optionIds: [] }] }, "answers.0.questionId"],
    [{ answers: [{ questionId: "q1", optionIds: "o1" }] }, "answers.0.optionIds"],
    [{ answers: [{ questionId: "q1", optionIds: [] }, { questionId: " q1 ", optionIds: [] }] }, "answers.1.questionId"],
    [{ answers: [{ questionId: "q1", optionIds: ["o1", " o1 "] }] }, "answers.0.optionIds.1"],
  ])("rejects malformed or duplicate answers before a transaction: %j", async (payload, field) => {
    const response = await post(payload);
    expect(response.status).toBe(400);
    expect(response.body.error.fields[field as string]).toBeDefined();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("returns 404 for a nonexistent quiz", async () => {
    mocks.quiz.mockResolvedValue(null);
    expect((await post()).status).toBe(404);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each([
    [{ answers: [{ questionId: "foreign-question", optionIds: [] }] }, "answers.0.questionId"],
    [{ answers: [{ questionId: "q1", optionIds: ["o3"] }] }, "answers.0.optionIds.0"],
    [{ answers: [{ questionId: "q2", optionIds: ["missing-option"] }] }, "answers.0.optionIds.0"],
    [{ answers: [{ questionId: "q1", optionIds: ["o1", "o2"] }] }, "answers.0.optionIds"],
  ])("validates ownership and type even on retries: %j", async (payload, field) => {
    mocks.existing.mockResolvedValue(receipt);
    const response = await post(payload);
    expect(response.status).toBe(400);
    expect(response.body.error.fields[field as string]).toBeDefined();
    expect(mocks.existing).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("returns the original receipt without replacing answers", async () => {
    mocks.existing.mockResolvedValue(receipt);
    const response = await post({ answers: [] });
    expect(response.status).toBe(200);
    expect(response.body.submissionId).toBe(receipt.id);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each([
    { modelName: "Submission", target: ["quizId", "studentId"] },
    { modelName: "Submission", target: "Submission_quizId_studentId_key" },
    { modelName: "Submission", driverAdapterError: { cause: {
      kind: "UniqueConstraintViolation", constraint: { index: "Submission_quizId_studentId_key" },
    } } },
  ])("recovers only a matching concurrent submission conflict: %j", async (meta) => {
    mocks.create.mockRejectedValue(conflict(meta));
    const response = await post();
    expect(response.status).toBe(200);
    expect(response.body.submissionId).toBe(receipt.id);
    expect(mocks.winner).toHaveBeenCalledWith({
      where: { quizId_studentId: { quizId: "quiz-demo", studentId: "student-demo" } },
      select: { id: true, submittedAt: true },
    });
  });

  it.each([
    { modelName: "SubmissionAnswer", target: ["submissionId", "questionId"] },
    { modelName: "Submission", target: ["id"] },
    { modelName: "Submission", driverAdapterError: { cause: {
      kind: "UniqueConstraintViolation", constraint: { index: "Submission_pkey" },
    } } },
    {},
  ])("does not disguise other unique errors as successful retries: %j", async (meta) => {
    mocks.create.mockRejectedValue(conflict(meta));
    expect((await post()).status).toBe(500);
    expect(mocks.winner).not.toHaveBeenCalled();
  });

  it("does not claim success when the concurrent winning record is missing", async () => {
    mocks.create.mockRejectedValue(conflict({ modelName: "Submission", target: ["quizId", "studentId"] }));
    mocks.winner.mockResolvedValue(null);
    expect((await post()).status).toBe(500);
  });

  it("returns a generic failure when writing any answer fails", async () => {
    mocks.create.mockRejectedValue(new Error("private database details"));
    const response = await post();
    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe("INTERNAL_ERROR");
    expect(response.text).not.toContain("private database details");
    expect(mocks.winner).not.toHaveBeenCalled();
  });
});

describe("grading boundaries", () => {
  it.each([
    [["b","a"], "CORRECT", 1], [["a"], "INCORRECT", 0], [["a","b","c"], "INCORRECT", 0],
    [["a","c"], "INCORRECT", 0], [[], "UNANSWERED", 0],
  ] as const)("grades %s against {a,b}", (selected, outcome, earnedPoints) => {
    expect(gradeSelection(selected, ["a","b"])).toEqual({ outcome, earnedPoints, possiblePoints:1 });
  });
  it.each([[-1,"ON_TIME"],[0,"ON_TIME"],[1,"LATE"]] as const)("compares receipt at deadline plus %i ms", (delta, expected) => {
    expect(submissionLateness(new Date(1000+delta),new Date(1000))).toBe(expected);
  });
});

describe("stored results", () => {
  const result = {
    id:"s", gradeStatus:"GRADED", earnedPoints:0, possiblePoints:1, submittedAt:receipt.submittedAt, deadlineAt:null,
    lateness:"UNKNOWN_HISTORICAL", quiz:{ id:"q", title:"Example" }, answers:[{
      outcome:"INCORRECT", earnedPoints:0, possiblePoints:1, selectedOptions:[{id:"wrong"}],
      question:{id:"q1", prompt:"Pick one", type:"SINGLE_CHOICE", options:[
        {id:"wrong",text:"A",isCorrect:false}, {id:"key",text:"B",isCorrect:true},
      ]},
    }],
  };
  it("reads a saved grade scoped to the session owner and exposes only the result DTO", async () => {
    mocks.result.mockResolvedValue(result);
    const res = await request(app).get("/api/submissions/s/result").set("X-Test-Role","STUDENT");
    expect(res.status).toBe(200);
    expect(mocks.result.mock.calls[0][0].where).toEqual({id:"s",studentId:"student-demo"});
    expect(res.body.questions[0]).toMatchObject({ correctOptionIds:["key"],selectedOptionIds:["wrong"],explanationEligible:true });
    expect(res.text).not.toContain("isCorrect");
  });
  it("disables explanation and key disclosure for unverified historical records", async () => {
    mocks.result.mockResolvedValue({...result,gradeStatus:"HISTORICAL_UNAVAILABLE",earnedPoints:null,possiblePoints:null});
    const res = await request(app).get("/api/submissions/s/result").set("X-Test-Role","STUDENT");
    expect(res.body.questions[0]).toMatchObject({outcome:null,correctOptionIds:null,explanationEligible:false});
  });
  it("hides an inaccessible result", async () => {
    mocks.result.mockResolvedValue(null);
    await request(app).get("/api/submissions/missing/result").set("X-Test-Role","STUDENT").expect(404);
  });
});
