import express from "express";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { HealthResponse } from "@quiz/shared";
import { prisma } from "./lib/prisma.ts";
import { AppError, errorHandler } from "./lib/errors.ts";
import { authRouter } from "./auth/routes.ts";
import { protectWrites } from "./auth/getCurrentUser.ts";
import { quizzesRouter, teacherQuizzesRouter } from "./modules/quizzes/routes.ts";
import { submissionsRouter, resultsRouter } from "./modules/submissions/routes.ts";
import { explanationRouter } from "./modules/explanations/routes.ts";

export const app = express();
app.disable("x-powered-by");
app.use("/api", (_req, res, next) => {
  res.locals.receivedAt = new Date();
  res.set("Cache-Control", "no-store");
  next();
});
app.use(express.json({ limit: "1mb" }));
app.get("/api/health", async (_req, res) => {
  await prisma.$queryRaw`SELECT 1`;
  const quiz = await prisma.quiz.findUnique({ where: { id: "quiz-demo" }, select: { id: true } });
  const body: HealthResponse = { status: "ok", database: "ok", demoQuizFound: quiz !== null };
  res.json(body);
});
app.use("/api", protectWrites);
app.use("/api/auth", authRouter);
app.use("/api/teacher/quizzes", teacherQuizzesRouter);
app.use("/api/quizzes/:quizId/submissions", submissionsRouter);
app.use("/api/quizzes", quizzesRouter);
app.use("/api/submissions/:submissionId/questions/:questionId/explanation", explanationRouter);
app.use("/api/submissions", resultsRouter);
app.use("/api", (_req, _res, next) => next(new AppError("NOT_FOUND", "API route not found.")));

const clientDist = fileURLToPath(new URL("../../client/dist/", import.meta.url));
if (existsSync(join(clientDist, "index.html"))) {
  app.use(express.static(clientDist));
  app.get("/{*path}", (req, res, next) => {
    if (!req.accepts("html") || req.path.split("/").at(-1)?.includes(".")) return next();
    res.sendFile(join(clientDist, "index.html"));
  });
}
app.use(errorHandler);
