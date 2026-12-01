import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.ts";
import { AppError } from "../lib/errors.ts";
import { currentSession, issueSession, revokeSession, userSelect } from "./getCurrentUser.ts";
import { verifyPassword } from "./password.ts";

const Login = z.strictObject({ email: z.string().trim().toLowerCase().pipe(z.email().max(254)), password: z.string().min(1).max(512) });
export const authRouter = Router();

authRouter.get("/session", async (req, res) => {
  const session = await currentSession(req);
  const csrfToken = session?.csrfToken ?? await issueSession(req, res, null);
  res.json({ user: session?.user ?? null, csrfToken });
});

authRouter.post("/login", async (req, res) => {
  const { email, password } = Login.parse(req.body);
  const session = await currentSession(req);
  if (!session) throw new AppError("UNAUTHENTICATED", "Start a session and sign in again.");
  const account = await prisma.user.findUnique({
    where: { email }, select: { ...userSelect, passwordHash: true },
  });
  const valid = await verifyPassword(password, account?.passwordHash ?? null);
  if (!valid || !account) throw new AppError("UNAUTHENTICATED", "Email or password is incorrect.");
  const csrfToken = await issueSession(req, res, account.id, session.id);
  res.json({ user: { id: account.id, name: account.name, role: account.role }, csrfToken });
});

authRouter.post("/logout", async (req, res) => {
  z.strictObject({}).parse(req.body ?? {});
  await revokeSession(req, res);
  res.sendStatus(204);
});
