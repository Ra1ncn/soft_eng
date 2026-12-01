import type { Prisma } from "../../generated/prisma/client.ts";

export const gradingVersion = "exact-set-v1";
export function gradeSelection(optionIds: readonly string[], correctIds: readonly string[]) {
  if (!optionIds.length) return { outcome: "UNANSWERED", earnedPoints: 0, possiblePoints: 1 } as const;
  const selected = new Set(optionIds);
  const matches = selected.size === correctIds.length && correctIds.every(id => selected.has(id));
  return { outcome: matches ? "CORRECT" as const : "INCORRECT" as const, earnedPoints: matches ? 1 : 0, possiblePoints: 1 } as const;
}
export function submissionLateness(receivedAt: Date, deadlineAt: Date) {
  return receivedAt > deadlineAt ? "LATE" as const : "ON_TIME" as const;
}
export const gradeSummarySelect = {
  gradeStatus: true, earnedPoints: true, possiblePoints: true, submittedAt: true, deadlineAt: true, lateness: true,
} as const;
type Summary = Prisma.SubmissionGetPayload<{ select: typeof gradeSummarySelect }>;
export function gradeSummary({ gradeStatus, earnedPoints, possiblePoints, submittedAt, deadlineAt, lateness }: Summary) {
  return { gradeStatus, earnedPoints, possiblePoints, submittedAt, deadlineAt, lateness };
}
