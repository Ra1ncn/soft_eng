import { z } from "zod";

const text = (limit: number) => z.string().regex(/\S/u).refine(value => [...value].length <= limit);
const ref = z.string().regex(/^O[1-9][0-9]*$/);
const refs = z.array(ref).max(64).refine(items => new Set(items).size === items.length);
export const inputSchema = z.strictObject({
  schemaVersion: z.literal("1"),
  question: z.strictObject({
    type: z.enum(["SINGLE_CHOICE", "MULTIPLE_SELECT"]), prompt: text(6000),
    options: z.array(z.strictObject({ ref, text: text(1000) })).min(2).max(64),
  }),
  correctOptionRefs: refs, selectedOptionRefs: refs, outcome: z.enum(["INCORRECT", "UNANSWERED"]),
}).refine(input => {
  const options = input.question.options.map(option => option.ref);
  const { correctOptionRefs: key, selectedOptionRefs: selected } = input;
  const inOrder = (values: string[]) => values.every((value, i) =>
    options.includes(value) && (i === 0 || options.indexOf(values[i - 1]) < options.indexOf(value)));
  return options.every((value, i) => value === "O" + (i + 1)) &&
    key.length > 0 && inOrder(key) && inOrder(selected) &&
    (input.question.type !== "SINGLE_CHOICE" || (key.length === 1 && selected.length <= 1)) &&
    ((selected.length === 0) === (input.outcome === "UNANSWERED")) && !sameSet(key, selected);
});
export type ExplanationInput = z.infer<typeof inputSchema>;
export const outputSchema = z.strictObject({
  schemaVersion: z.literal("1"), concept: text(240), errorExplanation: text(1200),
  correctReasoning: text(1200), reviewSuggestion: text(480), missedOptionRefs: refs,
  extraOptionRefs: refs, needsTeacherReview: z.boolean(), teacherReviewReason: text(480).nullable(),
}).refine(value => value.needsTeacherReview === (value.teacherReviewReason !== null));
export type ExplanationOutput = z.infer<typeof outputSchema>;

export const commandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("generate") }),
  z.strictObject({ action: z.literal("retry"), afterAttempt: z.number().int().positive() }),
]);
export type Command = z.infer<typeof commandSchema>;
export type Failure = "REFUSAL" | "TIMEOUT" | "INVALID_OUTPUT" | "PROVIDER_ERROR";
export type ExplanationState =
  | { status: "IDLE"; attempt: 0 }
  | { status: "PENDING"; attempt: number; pollAfterMs: number }
  | { status: "READY"; attempt: number; generatedAt: string; source: "FIXTURE" | "LIVE"; content: ExplanationOutput }
  | { status: "FAILED"; attempt: number; reason: Failure; canRetry: boolean };

function sameSet(left: string[], right: string[]) {
  return left.length === right.length && left.every(value => right.includes(value));
}
export function differences(input: ExplanationInput) {
  return {
    missedOptionRefs: input.correctOptionRefs.filter(ref => !input.selectedOptionRefs.includes(ref)),
    extraOptionRefs: input.selectedOptionRefs.filter(ref => !input.correctOptionRefs.includes(ref)),
  };
}
export function validateOutput(raw: unknown, input: ExplanationInput): ExplanationOutput | null {
  try {
    const encoded = typeof raw === "string" ? raw : JSON.stringify(raw);
    if (!encoded || Buffer.byteLength(encoded) > 32 * 1024) return null;
    const parsed = outputSchema.safeParse(typeof raw === "string" ? JSON.parse(encoded) : raw);
    if (!parsed.success) return null;
    const delta = differences(input);
    return sameSet(parsed.data.missedOptionRefs, delta.missedOptionRefs) &&
      sameSet(parsed.data.extraOptionRefs, delta.extraOptionRefs) ? parsed.data : null;
  } catch { return null; }
}
