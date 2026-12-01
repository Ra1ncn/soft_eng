import type { Request } from "express";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
const { findUnique } = vi.hoisted(() => ({ findUnique: vi.fn() }));
vi.mock("../lib/prisma.ts", () => ({ prisma: { session: { findUnique } } }));
import { getCurrentUser, requireRole } from "./getCurrentUser.ts";
import { hashPassword, verifyPassword } from "./password.ts";

const raw = "a".repeat(43);
const user = { id: "u1", name: "Student", role: "STUDENT" };
function request(headers: Record<string,string> = {}): Request {
  return { get: (name: string) => headers[name.toLowerCase()] } as unknown as Request;
}
beforeEach(() => vi.resetAllMocks());

describe("session identity", () => {
  it("looks up an opaque cookie by its digest and reuses the result during a request", async () => {
    findUnique.mockResolvedValue({ user, expiresAt: new Date(Date.now() + 60_000) });
    const req = request({ cookie: "other=c; quiz_session=" + raw });
    expect(await getCurrentUser(req)).toEqual(user);
    expect(await requireRole(req, "STUDENT")).toEqual(user);
    await expect(requireRole(req, "TEACHER")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(findUnique).toHaveBeenCalledOnce();
    expect(findUnique.mock.calls[0]![0].where.id).toBe(createHash("sha256").update(raw).digest("hex"));
  });
  it.each([{}, { "x-demo-role":"TEACHER" }, { cookie: "quiz_session=invalid" }])("ignores unverified identity", async (headers) => {
    await expect(getCurrentUser(request(headers as Record<string,string>))).rejects.toMatchObject({ status:401 });
    expect(findUnique).not.toHaveBeenCalled();
  });
  it.each([null, { user, expiresAt: new Date(0) }, { user:null, expiresAt: new Date(Date.now()+60_000) }])("rejects missing, expired or anonymous sessions", async (result) => {
    findUnique.mockResolvedValue(result);
    await expect(getCurrentUser(request({ cookie:"quiz_session=" + raw }))).rejects.toMatchObject({ code:"UNAUTHENTICATED" });
  });
  it("checks Argon2id hashes and rejects wrong passwords and unknown accounts", async () => {
    const encoded = await hashPassword("QuizStudio2026!");
    expect(encoded.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword("QuizStudio2026!", encoded)).toBe(true);
    expect(await verifyPassword("incorrect", encoded)).toBe(false);
    expect(await verifyPassword("guess", null)).toBe(false);
  });
});
