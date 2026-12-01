import { Router } from "express";
import { SubmitRequest, type SubmitResponse } from "@quiz/shared";
import { Prisma } from "../../generated/prisma/client.ts";
import { requireRole } from "../../auth/getCurrentUser.ts";
import { AppError } from "../../lib/errors.ts";
import { prisma } from "../../lib/prisma.ts";
import { gradeSelection, gradeSummary, gradeSummarySelect, gradingVersion, submissionLateness } from "./grading.ts";

export const submissionsRouter = Router({ mergeParams: true });
export const resultsRouter = Router();
const receiptSelect = { id: true, submittedAt: true } as const;

function isSubmissionConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002" ||
      error.meta?.modelName !== "Submission") return false;
  const adapter = error.meta.driverAdapterError as {
    cause?: { kind?: string; constraint?: { index?: string; fields?: string[] } };
  } | undefined;
  const constraint = adapter?.cause?.kind === "UniqueConstraintViolation" ? adapter.cause.constraint : undefined;
  const target = error.meta.target ?? constraint?.index ?? constraint?.fields;
  return target === "Submission_quizId_studentId_key" ||
    (Array.isArray(target) && target.length === 2 && target.includes("quizId") && target.includes("studentId"));
}

type GradingQuestion = {
  id: string; type: "SINGLE_CHOICE" | "MULTIPLE_SELECT"; options: { id: string; isCorrect: boolean }[];
};
function gradeAnswers(questions: GradingQuestion[], answers: SubmitRequest["answers"]) {
  const byQuestion = new Map(questions.map(q => [q.id, q]));
  const choices = new Map<string, string[]>();
  answers.forEach((answer, index) => {
    const prefix = `answers.${index}`;
    const question = byQuestion.get(answer.questionId);
    if (!question) throw new AppError("VALIDATION_ERROR", "Question does not belong to this quiz.", {
      [`${prefix}.questionId`]: "Question does not belong to this quiz.",
    });
    const allowed = new Set(question.options.map(option => option.id));
    answer.optionIds.forEach((id, optionIndex) => {
      if (!allowed.has(id)) throw new AppError("VALIDATION_ERROR", "Option does not belong to this question.", {
        [`${prefix}.optionIds.${optionIndex}`]: "Option does not belong to this question.",
      });
    });
    if (question.type === "SINGLE_CHOICE" && answer.optionIds.length > 1)
      throw new AppError("VALIDATION_ERROR", "Single-choice questions accept one selection.", {
        [`${prefix}.optionIds`]: "Choose at most one option.",
      });
    choices.set(answer.questionId, answer.optionIds);
  });
  return questions.map(question => {
    const selected = choices.get(question.id) ?? [];
    const key = question.options.filter(option => option.isCorrect).map(option => option.id);
    return {
      questionId: question.id, ...gradeSelection(selected, key),
      selectedOptions: { connect: selected.map(id => ({ id })) },
    };
  });
}

submissionsRouter.post<{ quizId: string }>("/", async (req, res) => {
  const receivedAt: Date = res.locals.receivedAt ?? new Date();
  const student = await requireRole(req, "STUDENT");
  const { answers } = SubmitRequest.parse(req.body);
  const quizId = req.params.quizId;
  const where = { quizId_studentId: { quizId, studentId: student.id } };
  let result;
  try {
    result = await prisma.$transaction(async tx => {
      const quiz = await tx.quiz.findFirst({
        where: { id: quizId, state: { in: ["PUBLISHED", "LEGACY_CLOSED"] }, participations: { some: { studentId: student.id } } },
        select: {
          state: true, deadlineAt: true,
          questions: { select: { id: true, type: true, options: { select: { id: true, isCorrect: true } } } },
        },
      });
      if (!quiz) throw new AppError("NOT_FOUND", "Joined quiz not found.");
      const graded = gradeAnswers(quiz.questions, answers);
      const existing = await tx.submission.findUnique({ where, select: receiptSelect });
      if (existing) return { receipt: existing, created: false };
      if (quiz.state !== "PUBLISHED" || !quiz.deadlineAt) throw new AppError("CONFLICT", "This quiz is closed to new submissions.");
      const receipt = await tx.submission.create({
        data: {
          quizId, studentId: student.id, submittedAt: receivedAt, deadlineAt: quiz.deadlineAt,
          lateness: submissionLateness(receivedAt, quiz.deadlineAt), gradeStatus: "GRADED",
          earnedPoints: graded.reduce((sum, answer) => sum + answer.earnedPoints, 0),
          possiblePoints: graded.length, gradingVersion, answers: { create: graded },
        },
        select: receiptSelect,
      });
      return { receipt, created: true };
    });
  } catch (error) {
    if (!isSubmissionConflict(error)) throw error;
    const receipt = await prisma.submission.findUnique({ where, select: receiptSelect });
    if (!receipt) throw error;
    result = { receipt, created: false };
  }
  const body: SubmitResponse = {
    submissionId: result.receipt.id, submittedAt: result.receipt.submittedAt.toISOString(),
  };
  res.status(result.created ? 201 : 200).json(body);
});

resultsRouter.get("/:submissionId/result", async (req, res) => {
  const student = await requireRole(req, "STUDENT");
  const submission = await prisma.submission.findFirst({
    where: { id: req.params.submissionId, studentId: student.id },
    select: {
      ...gradeSummarySelect, id: true, quiz: { select: { id: true, title: true } },
      answers: { orderBy: { question: { position: "asc" } }, select: {
        outcome: true, earnedPoints: true, possiblePoints: true,
        selectedOptions: { orderBy: { position: "asc" }, select: { id: true } },
        question: { select: {
          id: true, type: true, prompt: true,
          options: { orderBy: { position: "asc" }, select: { id: true, text: true, isCorrect: true } },
        } },
      } },
    },
  });
  if (!submission) throw new AppError("NOT_FOUND", "Result not found.");
  const graded = submission.gradeStatus === "GRADED";
  res.json({
    ...gradeSummary(submission), submissionId: submission.id, quizId: submission.quiz.id, title: submission.quiz.title,
    questions: submission.answers.map(({ question, selectedOptions, outcome, earnedPoints, possiblePoints }) => ({
      questionId: question.id, prompt: question.prompt, type: question.type,
      options: question.options.map(({ id, text }) => ({ id, text })),
      selectedOptionIds: selectedOptions.map(option => option.id),
      correctOptionIds: graded ? question.options.filter(option => option.isCorrect).map(option => option.id) : null,
      outcome: graded ? outcome : null, earnedPoints: graded ? earnedPoints : null, possiblePoints: graded ? possiblePoints : null,
      explanationEligible: graded && (outcome === "INCORRECT" || outcome === "UNANSWERED"),
    })),
  });
});
