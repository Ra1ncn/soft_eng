import express, { type Request, type Router } from "express";
import { AppError, errorHandler } from "../../lib/errors.ts";

// Router tests inject identity at the auth boundary. Database integration tests exercise real sessions and CSRF.
export async function testRole(req: Request, role: "TEACHER" | "STUDENT") {
  const actual = req.get("X-Test-Role");
  if (actual !== "TEACHER" && actual !== "STUDENT") throw new AppError("UNAUTHENTICATED", "Sign in.");
  if (actual !== role) throw new AppError("FORBIDDEN", "Role forbidden.");
  return { id: actual === "TEACHER" ? "teacher-demo" : "student-demo", role: actual };
}
export function routerApp(...routes: [string, Router][]) {
  const app = express();
  app.use(express.json());
  for (const [path, router] of routes) app.use(path, router);
  app.use(errorHandler);
  return app;
}
