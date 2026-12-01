import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { CookieOptions, Request, RequestHandler, Response } from "express";
import { prisma } from "../lib/prisma.ts";
import { AppError } from "../lib/errors.ts";

const cookieName = "quiz_session";
const csrfHeader = "X-CSRF-Token";
const sessionAgeMs = 12 * 60 * 60 * 1000;
const anonymousAgeMs = 20 * 60 * 1000;
export const userSelect = { id: true, name: true, role: true } as const;
const token = () => randomBytes(32).toString("base64url");
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

function cookieOptions(req: Request): CookieOptions {
  return { httpOnly: true, sameSite: "lax", path: "/", secure: req.secure || !!process.env.APP_ORIGIN?.startsWith("https://") };
}

function sessionKey(req: Request) {
  const match = req.get("cookie")?.split(";").map((v) => v.trim()).find((v) => v.startsWith(cookieName + "="));
  const raw = match?.slice(cookieName.length + 1);
  return raw && /^[A-Za-z0-9_-]{43}$/.test(raw) ? digest(raw) : null;
}

async function loadSession(req: Request) {
  const id = sessionKey(req);
  if (!id) return null;
  const session = await prisma.session.findUnique({ where: { id }, include: { user: { select: userSelect } } });
  return session && session.expiresAt > new Date() ? session : null;
}

const requests = new WeakMap<Request, ReturnType<typeof loadSession>>();
export function currentSession(req: Request) {
  let query = requests.get(req);
  if (!query) {
    query = loadSession(req);
    requests.set(req, query);
  }
  return query;
}

export async function getCurrentUser(req: Request) {
  const user = (await currentSession(req))?.user;
  if (!user) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
  return user;
}

export async function requireRole(req: Request, role: "TEACHER" | "STUDENT") {
  const user = await getCurrentUser(req);
  if (user.role !== role) throw new AppError("FORBIDDEN", "This action is unavailable for your account.");
  return user;
}

export async function issueSession(req: Request, res: Response, userId: string | null, previous?: string) {
  const raw = token();
  const csrfToken = token();
  const maxAge = userId ? sessionAgeMs : anonymousAgeMs;
  const expiresAt = new Date(Date.now() + maxAge);
  await prisma.$transaction(async (tx) => {
    if (previous) {
      const removed = await tx.session.deleteMany({ where: { id: previous, expiresAt: { gt: new Date() } } });
      if (!removed.count) throw new AppError("UNAUTHENTICATED", "Your session expired. Reload and sign in.");
    }
    await tx.session.deleteMany({ where: { expiresAt: { lte: new Date() } } });
    await tx.session.create({ data: { id: digest(raw), userId, csrfToken, expiresAt } });
  });
  res.cookie(cookieName, raw, { ...cookieOptions(req), maxAge });
  return csrfToken;
}

export async function revokeSession(req: Request, res: Response) {
  const id = sessionKey(req);
  if (id) await prisma.session.deleteMany({ where: { id } });
  res.clearCookie(cookieName, cookieOptions(req));
}

function allowedBrowserOrigin(req: Request): boolean {
  const origin = req.get("origin");
  // CLI clients may omit Origin; they still have to present the session-bound CSRF token.
  if (!origin) return req.get("sec-fetch-site") !== "cross-site";
  const candidate = `${req.protocol}://${req.get("host")}`;
  if (origin === candidate || origin === process.env.APP_ORIGIN) return true;
  const port = process.env.VITE_PORT || "5173";
  return process.env.NODE_ENV !== "production" && [`http://localhost:${port}`, `http://127.0.0.1:${port}`].includes(origin);
}

export const protectWrites: RequestHandler = async (req, _res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const session = await currentSession(req);
  if (!session || (!session.userId && req.path !== "/auth/login")) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
  const value = req.get(csrfHeader);
  if (!allowedBrowserOrigin(req) || !value || value.length !== session.csrfToken.length
      || !timingSafeEqual(Buffer.from(digest(value)), Buffer.from(digest(session.csrfToken)))) {
    throw new AppError("FORBIDDEN", "Your security token has expired or is invalid. Reload the page.");
  }
  next();
};
