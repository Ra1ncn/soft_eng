import { z } from "zod";

export const DemoRole = z.enum(["TEACHER", "STUDENT"]);
export type DemoRole = z.infer<typeof DemoRole>;
export const QuestionType = z.enum(["SINGLE_CHOICE", "MULTIPLE_SELECT"]);
export type QuestionType = z.infer<typeof QuestionType>;

const NonEmptyString = z.string().trim().min(1, "不能为空");
const CreateQuestion = z.object({
  prompt: NonEmptyString,
  type: QuestionType,
  options: z.array(z.object({ text: NonEmptyString, isCorrect: z.boolean() })).min(2, "至少需要两个选项"),
}).refine((q) => {
  const count = q.options.filter((option) => option.isCorrect).length;
  return q.type === "SINGLE_CHOICE" ? count === 1 : count >= 1;
}, { message: "正确选项数量不符合题型要求", path: ["options"] });

export const CreateQuizRequest = z.object({
  title: NonEmptyString,
  questions: z.array(CreateQuestion).min(1, "至少需要一道题"),
});
export type CreateQuizRequest = z.infer<typeof CreateQuizRequest>;

export const SubmitRequest = z.object({
  answers: z.array(z.object({
    questionId: NonEmptyString,
    optionIds: z.array(NonEmptyString),
  })),
}).superRefine(({ answers }, ctx) => {
  const questions = new Set<string>();
  answers.forEach((answer, index) => {
    if (questions.has(answer.questionId)) {
      ctx.addIssue({ code: "custom", path: ["answers", index, "questionId"], message: "题目不能重复" });
    }
    questions.add(answer.questionId);
    const options = new Set<string>();
    answer.optionIds.forEach((id, optionIndex) => {
      if (options.has(id)) {
        ctx.addIssue({ code: "custom", path: ["answers", index, "optionIds", optionIndex], message: "选项不能重复" });
      }
      options.add(id);
    });
  });
});
export type SubmitRequest = z.infer<typeof SubmitRequest>;

// 归属关系和单选最多选一个需要数据库题型，交由 D 在事务写入前验证。
const Id = z.string().min(1);
const Timestamp = z.iso.datetime();
export const CreateQuizResponse = z.object({ id: Id, title: z.string(), createdAt: Timestamp });
export type CreateQuizResponse = z.infer<typeof CreateQuizResponse>;
export const QuizListResponse = z.object({ quizzes: z.array(z.object({
  id: Id, title: z.string(), questionCount: z.number().int().nonnegative(),
  deadlineAt: Timestamp.nullable().optional(), submissionId: Id.nullable().optional(), submittedAt: Timestamp.nullable(),
})) });
export type QuizListResponse = z.infer<typeof QuizListResponse>;
export const QuizDetailResponse = z.object({
  id: Id, title: z.string(), submittedAt: Timestamp.nullable(),
  deadlineAt: Timestamp.nullable().optional(), submissionId: Id.nullable().optional(),
  questions: z.array(z.object({
    id: Id, prompt: z.string(), type: QuestionType,
    // strict 拒绝意外暴露 isCorrect；C 仍必须在 Prisma 查询中显式 select。
    options: z.array(z.strictObject({ id: Id, text: z.string() })),
  })),
});
export type QuizDetailResponse = z.infer<typeof QuizDetailResponse>;
export const SubmitResponse = z.object({ submissionId: Id, submittedAt: Timestamp });
export type SubmitResponse = z.infer<typeof SubmitResponse>;
export const HealthResponse = z.object({ status: z.literal("ok"), database: z.literal("ok"), demoQuizFound: z.boolean() });
export type HealthResponse = z.infer<typeof HealthResponse>;

export const ErrorCode = z.enum(["VALIDATION_ERROR", "UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "CONFLICT", "INTERNAL_ERROR", "AI_NOT_CONFIGURED", "AI_LIMIT_REACHED", "AI_CONTEXT_UNSUPPORTED"]);
export type ErrorCode = z.infer<typeof ErrorCode>;
export const ApiErrorResponse = z.object({ error: z.object({
  code: ErrorCode, message: z.string(), fields: z.record(z.string(), z.string()).optional(),
}) });
export type ApiErrorResponse = z.infer<typeof ApiErrorResponse>;

export const UserSummary = z.object({ id: Id, name: z.string(), role: DemoRole });
export type UserSummary = z.infer<typeof UserSummary>;
export const SessionResponse = z.object({ user: UserSummary.nullable(), csrfToken: z.string().min(1) });
const Revision = z.number().int().nonnegative();
export const TeacherQuizSummary = z.object({
  id: Id, title: z.string(), state: z.enum(["DRAFT", "PUBLISHED", "LEGACY_CLOSED"]),
  revision: Revision, createdAt: Timestamp, deadlineAt: Timestamp.nullable(),
});
export const TeacherQuizList = z.object({ quizzes: z.array(TeacherQuizSummary) });
export const DraftDetail = TeacherQuizSummary.extend({
  questions: z.array(z.object({ prompt: z.string(), type: QuestionType,
    options: z.array(z.object({ text: z.string(), isCorrect: z.boolean() })) })),
  publishedAt: Timestamp.nullable(), accessCode: z.string().nullable(), shareUrl: z.string().nullable(),
});
export type DraftDetail = z.infer<typeof DraftDetail>;
export const Publication = z.object({ id: Id, state: z.literal("PUBLISHED"), revision: Revision,
  publishedAt: Timestamp, deadlineAt: Timestamp, accessCode: z.string(), shareUrl: z.string() });
export const JoinResponse = z.object({ quizId: Id, submissionId: Id.nullable() });
const GradeSummary = z.object({ gradeStatus: z.enum(["GRADED","HISTORICAL_UNAVAILABLE"]),
  earnedPoints: Revision.nullable(), possiblePoints: Revision.nullable(), submittedAt: Timestamp,
  deadlineAt: Timestamp.nullable(), lateness: z.enum(["ON_TIME","LATE","UNKNOWN_HISTORICAL"]) });
export const TeacherResults = z.object({ quizId: Id, title: z.string(), submissions: z.array(
  GradeSummary.extend({ submissionId: Id, student: z.object({ id: Id, name: z.string() }) })) });
export const StudentResult = GradeSummary.extend({ submissionId: Id, quizId: Id, title: z.string(), questions: z.array(z.object({
  questionId: Id, prompt: z.string(), type: QuestionType, options: z.array(z.object({id:Id,text:z.string()})),
  selectedOptionIds: z.array(Id), correctOptionIds: z.array(Id).nullable(), outcome: z.enum(["CORRECT","INCORRECT","UNANSWERED"]).nullable(),
  earnedPoints: Revision.nullable(), possiblePoints: Revision.nullable(), explanationEligible: z.boolean(),
})) });
const Feedback = z.strictObject({schemaVersion:z.literal("1"),concept:z.string(),errorExplanation:z.string(),
  correctReasoning:z.string(),reviewSuggestion:z.string(),missedOptionRefs:z.array(Id),extraOptionRefs:z.array(Id),
  needsTeacherReview:z.boolean(),teacherReviewReason:z.string().nullable()});
export const ExplanationState = z.discriminatedUnion("status", [
  z.object({status:z.literal("IDLE"),attempt:z.literal(0)}),
  z.object({status:z.literal("PENDING"),attempt:Revision,pollAfterMs:z.number().int().positive()}),
  z.object({status:z.literal("READY"),attempt:Revision,source:z.enum(["LIVE","FIXTURE"]),generatedAt:Timestamp,content:Feedback}),
  z.object({status:z.literal("FAILED"),attempt:Revision,reason:z.enum(["TIMEOUT","REFUSAL","INVALID_OUTPUT","PROVIDER_ERROR"]),canRetry:z.boolean()}),
]);
export type ExplanationState = z.infer<typeof ExplanationState>;
