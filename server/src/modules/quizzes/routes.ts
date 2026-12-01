import { randomBytes } from "node:crypto";
import { Router } from "express";
import { QuestionType } from "@quiz/shared";
import { z } from "zod";
import { requireRole } from "../../auth/getCurrentUser.ts";
import { Prisma } from "../../generated/prisma/client.ts";
import { AppError } from "../../lib/errors.ts";
import { prisma } from "../../lib/prisma.ts";
import { gradeSummary, gradeSummarySelect } from "../submissions/grading.ts";

export const quizzesRouter = Router();
export const teacherQuizzesRouter = Router();

const draftQuestion = z.strictObject({
  prompt: z.string().trim(),
  type: QuestionType,
  options: z.array(z.strictObject({ text: z.string().trim(), isCorrect: z.boolean() })),
});
const draft = z.strictObject({
  title: z.string().trim(),
  deadlineAt: z.iso.datetime({ offset: true }).nullable().optional(),
  questions: z.array(draftQuestion),
});
const revision = z.number().int().positive();
const edit = draft.extend({ revision, deadlineAt: z.iso.datetime({ offset: true }).nullable() });
const publish = z.strictObject({ revision });
const join = z.strictObject({ code: z.string().trim().min(1).max(128).transform(value => value.toUpperCase()) });

export function publicationIssues(record: {
  title: string; deadlineAt: Date | null; questions: z.infer<typeof draftQuestion>[];
}): Record<string, string> {
  const fields: Record<string, string> = {};
  if (!record.title.trim()) fields.title = "Enter a quiz title.";
  if (!record.deadlineAt) fields.deadlineAt = "Set a deadline before publishing.";
  if (!record.questions.length) fields.questions = "Add at least one question.";
  record.questions.forEach((question, index) => {
    const prefix = `questions.${index}`;
    if (!question.prompt.trim()) fields[`${prefix}.prompt`] = "Enter a question.";
    const correctCount = question.options.filter(option => option.isCorrect).length;
    if (question.options.length < 2) fields[`${prefix}.options`] = "Add at least two options.";
    else if (question.type === "SINGLE_CHOICE" && correctCount !== 1)
      fields[`${prefix}.options`] = "Mark exactly one correct option.";
    else if (question.type === "MULTIPLE_SELECT" && correctCount === 0)
      fields[`${prefix}.options`] = "Mark at least one correct option.";
    question.options.forEach((option, optionIndex) => {
      if (!option.text.trim()) fields[`${prefix}.options.${optionIndex}.text`] = "Enter option text.";
    });
  });
  return fields;
}

const teacherSummary = {
  id: true, title: true, state: true, revision: true, deadlineAt: true, createdAt: true,
} as const;
const teacherDetail = {
  ...teacherSummary, publishedAt: true, accessCode: true,
  questions: {
    orderBy: { position: "asc" },
    select: {
      type: true, prompt: true,
      options: { orderBy: { position: "asc" }, select: { text: true, isCorrect: true } },
    },
  },
} satisfies Prisma.QuizSelect;

function questionsCreate(questions: z.infer<typeof draftQuestion>[]) {
  return questions.map(({ prompt, type, options }, position) => ({
    prompt, type, position,
    options: { create: options.map((option, index) => ({ ...option, position: index })) },
  }));
}
function withShareUrl<T extends { accessCode: string | null }>(quiz: T) {
  return { ...quiz, shareUrl: quiz.accessCode ? `/join/${encodeURIComponent(quiz.accessCode)}` : null };
}
function missingQuiz() { return new AppError("NOT_FOUND", "Quiz not found."); }
function editConflict() { return new AppError("CONFLICT", "This draft changed or was published. Reopen it before editing."); }

quizzesRouter.post("/", async (req, res) => {
  const teacher = await requireRole(req, "TEACHER");
  const body = draft.parse(req.body);
  const quiz = await prisma.quiz.create({
    data: {
      teacherId: teacher.id, title: body.title, deadlineAt: body.deadlineAt ? new Date(body.deadlineAt) : null,
      questions: { create: questionsCreate(body.questions) },
    },
    select: teacherDetail,
  });
  res.status(201).json(withShareUrl(quiz));
});

teacherQuizzesRouter.get("/", async (req, res) => {
  const teacher = await requireRole(req, "TEACHER");
  const quizzes = await prisma.quiz.findMany({
    where: { teacherId: teacher.id }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], select: teacherSummary,
  });
  res.json({ quizzes });
});

teacherQuizzesRouter.get("/:quizId", async (req, res) => {
  const teacher = await requireRole(req, "TEACHER");
  const quiz = await prisma.quiz.findFirst({
    where: { id: req.params.quizId, teacherId: teacher.id }, select: teacherDetail,
  });
  if (!quiz) throw missingQuiz();
  res.json(withShareUrl(quiz));
});

teacherQuizzesRouter.put("/:quizId", async (req, res) => {
  const teacher = await requireRole(req, "TEACHER");
  const body = edit.parse(req.body);
  const where = { id: req.params.quizId, teacherId: teacher.id };
  const quiz = await prisma.$transaction(async tx => {
    const claimed = await tx.quiz.updateMany({
      where: { ...where, state: "DRAFT", revision: body.revision },
      data: { revision: { increment: 1 }, title: body.title, deadlineAt: body.deadlineAt ? new Date(body.deadlineAt) : null },
    });
    if (!claimed.count) {
      if (!await tx.quiz.count({ where })) throw missingQuiz();
      throw editConflict();
    }
    await tx.question.deleteMany({ where: { quizId: where.id } });
    return tx.quiz.update({
      where: { id: where.id }, data: { questions: { create: questionsCreate(body.questions) } }, select: teacherDetail,
    });
  });
  res.json(withShareUrl(quiz));
});

const publishedSelect = {
  id: true, state: true, revision: true, publishedAt: true, deadlineAt: true, accessCode: true,
} as const;
function publishDraft(id: string, teacherId: string, expectedRevision: number) {
  return prisma.$transaction(async tx => {
    const where = { id, teacherId };
    const quiz = await tx.quiz.findFirst({ where, select: teacherDetail });
    if (!quiz) throw missingQuiz();
    if (quiz.state === "PUBLISHED") return tx.quiz.findUniqueOrThrow({ where: { id }, select: publishedSelect });
    if (quiz.state !== "DRAFT" || quiz.revision !== expectedRevision) throw editConflict();
    const issues = publicationIssues(quiz);
    if (Object.keys(issues).length) throw new AppError("VALIDATION_ERROR", "Review the highlighted fields before publishing.", issues);
    const changed = await tx.quiz.updateMany({
      where: { ...where, state: "DRAFT", revision: expectedRevision },
      data: { state: "PUBLISHED", revision: { increment: 1 }, publishedAt: new Date(), accessCode: randomBytes(5).toString("hex").toUpperCase() },
    });
    const current = await tx.quiz.findUniqueOrThrow({ where: { id }, select: publishedSelect });
    if (!changed.count && current.state !== "PUBLISHED") throw editConflict();
    return current;
  });
}

teacherQuizzesRouter.post("/:quizId/publish", async (req, res) => {
  const teacher = await requireRole(req, "TEACHER");
  const body = publish.parse(req.body);
  // The generated access code is the only unique field this update can change.
  for (let attempt = 1; ; attempt++) {
    try {
      const quiz = await publishDraft(req.params.quizId, teacher.id, body.revision);
      res.json(withShareUrl(quiz));
      return;
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002" || attempt >= 4) throw error;
    }
  }
});

quizzesRouter.post("/join", async (req, res) => {
  const student = await requireRole(req, "STUDENT");
  const { code } = join.parse(req.body);
  const quiz = await prisma.quiz.findFirst({
    where: { accessCode: code, state: "PUBLISHED" },
    select: { id: true, submissions: { where: { studentId: student.id }, select: { id: true }, take: 1 } },
  });
  if (!quiz) throw new AppError("NOT_FOUND", "No published quiz matches this code.");
  await prisma.quizParticipation.createMany({
    data: [{ studentId: student.id, quizId: quiz.id }], skipDuplicates: true,
  });
  res.json({ quizId: quiz.id, submissionId: quiz.submissions[0]?.id ?? null });
});

function joined(studentId: string): Prisma.QuizWhereInput {
  return { state: { in: ["PUBLISHED", "LEGACY_CLOSED"] }, participations: { some: { studentId } } };
}
function studentSummarySelect(studentId: string) {
  return {
    id: true, title: true, deadlineAt: true, _count: { select: { questions: true } },
    submissions: { where: { studentId }, select: { id: true, submittedAt: true }, take: 1 },
  } as const;
}
type StudentSummaryRecord = Prisma.QuizGetPayload<{ select: ReturnType<typeof studentSummarySelect> }>;
function studentSummary(quiz: StudentSummaryRecord) {
  return {
    id: quiz.id, title: quiz.title, deadlineAt: quiz.deadlineAt, questionCount: quiz._count.questions,
    submissionId: quiz.submissions[0]?.id ?? null, submittedAt: quiz.submissions[0]?.submittedAt ?? null,
  };
}
quizzesRouter.get("/", async (req, res) => {
  const student = await requireRole(req, "STUDENT");
  const quizzes = await prisma.quiz.findMany({
    where: joined(student.id), orderBy: [{ createdAt: "desc" }, { id: "asc" }], select: studentSummarySelect(student.id),
  });
  res.json({ quizzes: quizzes.map(studentSummary) });
});
quizzesRouter.get("/:quizId", async (req, res) => {
  const student = await requireRole(req, "STUDENT");
  const quiz = await prisma.quiz.findFirst({
    where: { ...joined(student.id), id: req.params.quizId },
    select: {
      ...studentSummarySelect(student.id),
      questions: { orderBy: { position: "asc" }, select: {
        id: true, type: true, prompt: true,
        options: { orderBy: { position: "asc" }, select: { id: true, text: true } },
      } },
    },
  });
  if (!quiz) throw missingQuiz();
  res.json({ ...studentSummary(quiz), questions: quiz.questions.map(({ id, prompt, type, options }) => ({
    id, prompt, type, options: options.map(({ id, text }) => ({ id, text })),
  })) });
});

teacherQuizzesRouter.get("/:quizId/results", async (req, res) => {
  const teacher = await requireRole(req, "TEACHER");
  const quiz = await prisma.quiz.findFirst({
    where: { id: req.params.quizId, teacherId: teacher.id },
    select: {
      id: true, title: true, submissions: {
        orderBy: [{ submittedAt: "desc" }, { id: "asc" }],
        select: { ...gradeSummarySelect, id: true, student: { select: { id: true, name: true } } },
      },
    },
  });
  if (!quiz) throw missingQuiz();
  res.json({ quizId: quiz.id, title: quiz.title, submissions: quiz.submissions.map(row => ({
    ...gradeSummary(row), submissionId: row.id, student: row.student,
  })) });
});
