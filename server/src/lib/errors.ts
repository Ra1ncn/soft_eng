import type { ErrorRequestHandler } from "express";
import type { ApiErrorResponse, ErrorCode } from "@quiz/shared";
import { ZodError } from "zod";

const statusByCode: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400, UNAUTHENTICATED: 401, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409,
  AI_CONTEXT_UNSUPPORTED: 422, AI_LIMIT_REACHED: 429, INTERNAL_ERROR: 500, AI_NOT_CONFIGURED: 503,
};
export class AppError extends Error {
  readonly status: number;
  constructor(readonly code: ErrorCode, message: string, readonly fields?: Record<string, string>) {
    super(message);
    this.status = statusByCode[code];
  }
}

export const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
  let normalized: AppError;
  if (error instanceof ZodError) {
    const fields: Record<string, string> = {};
    for (const issue of error.issues) {
      const path = issue.path.join(".") || "body";
      fields[path] ??= issue.message;
    }
    normalized = new AppError("VALIDATION_ERROR", "One or more fields are invalid.", fields);
  } else if (error instanceof SyntaxError && "type" in error && error.type === "entity.parse.failed") {
    normalized = new AppError("VALIDATION_ERROR", "The request body must be valid JSON.");
  } else if (typeof error === "object" && error !== null && "type" in error && error.type === "entity.too.large") {
    normalized = new AppError("VALIDATION_ERROR", "The request exceeds the 1 MiB limit.");
  } else {
    normalized = error instanceof AppError ? error : new AppError("INTERNAL_ERROR", "An unexpected server error occurred.");
  }
  if (normalized.status === 500) console.error(error);
  const body: ApiErrorResponse = { error: {
    code: normalized.code,
    message: normalized.status === 500 ? "An unexpected server error occurred." : normalized.message,
    ...(normalized.status === 400 && normalized.fields ? { fields: normalized.fields } : {}),
  } };
  res.status(normalized.status).json(body);
};
