import { ApiErrorResponse } from "@quiz/shared";

export class ApiFetchError extends Error {
  constructor(readonly status: number, readonly error: ApiErrorResponse["error"]) {
    super(error.message);
  }
}

let csrfToken = "";
export function setCsrfToken(token: string) { csrfToken = token; }
export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  if (!path.startsWith("/api/")) throw new Error("apiFetch 仅支持本项目 /api/ 路径");
  const headers = new Headers(options.headers);
  if (!["GET", "HEAD"].includes(options.method?.toUpperCase() ?? "GET") && csrfToken) headers.set("X-CSRF-Token", csrfToken);
  if (options.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(path, { ...options, headers, credentials: "same-origin" });
  const text = await response.text();
  if (response.ok && text === "") return undefined as T;
  const genericError: ApiErrorResponse["error"] = {
    code: "INTERNAL_ERROR",
    message: "The service returned an unexpected response. Please try again.",
  };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ApiFetchError(response.status, genericError);
  }
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith("/api/auth/") && typeof window !== "undefined") window.dispatchEvent(new Event("quiz-session-expired"));
    const parsed = ApiErrorResponse.safeParse(body);
    throw new ApiFetchError(response.status, parsed.success ? parsed.data.error : genericError);
  }
  return body as T;
}
