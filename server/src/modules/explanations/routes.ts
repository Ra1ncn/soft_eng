import { Router } from "express";
import { commandSchema } from "./contracts.ts";
import { getExplanation, requestExplanation, UsageLimitError } from "./service.ts";
import { requireRole } from "../../auth/getCurrentUser.ts";

export const explanationRouter = Router({ mergeParams: true });
type Params = { submissionId: string; questionId: string };
explanationRouter.get<Params>("/", async (req, res) => {
  const user = await requireRole(req, "STUDENT");
  res.set("Cache-Control", "no-store").json(await getExplanation(user.id, req.params.submissionId, req.params.questionId));
});
explanationRouter.post<Params>("/", async (req, res) => {
  const user = await requireRole(req, "STUDENT");
  const command = commandSchema.parse(req.body);
  try {
    const result = await requestExplanation(user.id, req.params.submissionId, req.params.questionId, command);
    res.status(result.status === "PENDING" ? 202 : 200).set("Cache-Control", "no-store").json(result);
  } catch (error) {
    if (error instanceof UsageLimitError) res.set("Retry-After", String(error.retryAfter));
    throw error;
  }
});
