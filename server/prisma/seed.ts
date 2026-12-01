import "dotenv/config";
import { hashPassword } from "../src/auth/password.ts";
import { prisma } from "../src/lib/prisma.ts";

const accounts = [
  { id: "teacher-demo", name: "Demo Teacher", email: "teacher@example.test", role: "TEACHER" },
  { id: "student-demo", name: "Demo Student", email: "student@example.test", role: "STUDENT" },
  { id: "teacher-demo-2", name: "Second Teacher", email: "teacher2@example.test", role: "TEACHER" },
  { id: "student-demo-2", name: "Second Student", email: "student2@example.test", role: "STUDENT" },
] as const;

async function seed() {
  const password = process.env.QUIZ_DEMO_PASSWORD || (process.env.NODE_ENV !== "production" ? "QuizStudio2026!" : "");
  if (!password) throw new Error("Specify QUIZ_DEMO_PASSWORD before provisioning accounts in production.");

  for (const account of accounts) {
    const existing = await prisma.user.findUnique({ where: { id: account.id }, select: { passwordHash: true } });
    if (existing?.passwordHash) continue;
    const passwordHash = await hashPassword(password);
    await prisma.$transaction(async (tx) => {
      await tx.user.upsert({ where: { id: account.id }, create: { ...account, passwordHash }, update: {} });
      await tx.user.updateMany({ where: { id: account.id, passwordHash: null }, data: { passwordHash } });
    });
  }

  await prisma.$transaction(async (tx) => {
    const original = await tx.quiz.findUnique({ where: { id: "quiz-demo" }, select: { accessCode: true } });
    // Preserve midterm drafts and closed quizzes. Use a separate sample on an upgraded database.
    const quizId = original && original.accessCode !== "QUIZDEMO" ? "quiz-demo-final" : "quiz-demo";
    const now = new Date();
    const questions = [
      {
        id: quizId + "-q1", position: 0, type: "SINGLE_CHOICE" as const,
        prompt: "Which item uniquely identifies a row in a database table?",
        options: [
          { text: "Primary key", isCorrect: true },
          { text: "Regular index", isCorrect: false },
        ],
      },
      {
        id: quizId + "-q2", position: 1, type: "MULTIPLE_SELECT" as const,
        prompt: "Which properties must a primary key have?",
        options: [
          { text: "Values are unique", isCorrect: true },
          { text: "Values cannot be NULL", isCorrect: true },
          { text: "Values may repeat", isCorrect: false },
        ],
      },
    ];
    await tx.quiz.upsert({
      where: { id: quizId }, update: {},
      create: {
        id: quizId, title: "Database fundamentals", teacherId: "teacher-demo", state: "PUBLISHED", accessCode: "QUIZDEMO",
        publishedAt: now, deadlineAt: new Date(now.getTime() + 7 * 86_400_000),
        questions: { create: questions.map(({ options, ...question }) => ({
          ...question, options: { create: options.map((option, position) => ({
            ...option, position, id: question.id + "-o" + (position + 1),
          })) },
        })) },
      },
    });
    await tx.quizParticipation.upsert({
      where: { studentId_quizId: { studentId: "student-demo", quizId } },
      create: { studentId: "student-demo", quizId }, update: {},
    });
  });
  console.log("Local accounts and sample quiz are ready. Sample join code: QUIZDEMO.");
}

seed().catch((err: unknown) => {
  console.error("Could not provision local accounts and sample quiz:", err instanceof Error ? err.message : "unknown error");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
