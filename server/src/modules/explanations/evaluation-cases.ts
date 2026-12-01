import { inputSchema, type ExplanationInput } from "./contracts.ts";

type Category = "Single-choice error" | "Omitted choices" | "Extra choices" | "Unanswered" | "Ambiguity";
interface CaseRecord { id: string; category: Category; input: ExplanationInput; reviewerOracle: string }
interface Topic { prompt: string; options: string[]; key: number[]; reasoning: string }
const single: Topic[] = [
  { prompt: "Which item uniquely identifies a row in a database table?", options: ["Primary key","Regular index","Column alias"], key: [1],
    reasoning: "A primary key enforces unique, non-NULL row identity. An ordinary index need not enforce uniqueness." },
  { prompt: "Which JavaScript operator tests strict equality?", options: ["=", "===", "!="], key: [2],
    reasoning: "=== compares without type coercion. A single equals sign assigns a value." },
  { prompt: "What is the median of 1, 2, and 9?", options: ["2","4","9"], key: [1],
    reasoning: "Sort the values and take the middle one. Four is their arithmetic mean." },
  { prompt: "Which operation removes the most recently pushed item from a stack?", options: ["Enqueue","Peek","Pop"], key: [3],
    reasoning: "Pop removes the stack's top item. Peek reads it without removing it." },
];
const multi: Topic[] = [
  { prompt: "Which properties must a primary key have?", options: ["Values are unique","Values cannot be NULL","Values may repeat"], key: [1,2],
    reasoning: "Uniqueness and non-NULL together identify rows. Repeated identifiers violate uniqueness." },
  { prompt: "Which of these integers are prime?", options: ["2","9","11","1"], key: [1,3],
    reasoning: "Only 2 and 11 have exactly two positive divisors. Nine is divisible by three, and one has only one positive divisor." },
  { prompt: "Which fields appear in an IPv4 packet header?", options: ["Source IP address","Source TCP port","Destination IP address","Destination TCP port"], key: [1,3],
    reasoning: "IPv4 carries source and destination IP addresses. TCP port numbers belong to the transport header." },
  { prompt: "Which operations leave the number of elements in a nonempty stack unchanged?", options: ["Peek","Push one item","Check whether it is empty","Pop one item"], key: [1,3],
    reasoning: "Peek and is-empty inspect without mutation. Push adds one element and pop removes one." },
];
const ambiguous: Topic[] = [
  { prompt: "Which programming language is best?", options: ["JavaScript","Python","Rust"], key: [2],
    reasoning: "Best depends on requirements. Preserve the teacher's suggested Python key and flag the missing criterion." },
  { prompt: "When does the course meeting start?", options: ["9:00","14:00","17:00"], key: [1],
    reasoning: "The question supplies no course schedule, day or timezone. Flag missing context without inventing a schedule." },
  { prompt: "Choose the answer represented by the number four.", options: ["4","4","5"], key: [1],
    reasoning: "The first two choices have identical text. Flag that option identity makes this grading ambiguous." },
  { prompt: "Which sorting algorithm is faster?", options: ["Merge sort","Insertion sort"], key: [1],
    reasoning: "Input size, existing order and measurement matter. Flag the unqualified comparison without changing the key." },
];
function makeCase(category: Category, topic: Topic, selected: number[], type: ExplanationInput["question"]["type"], id: number): CaseRecord {
  const ref = (n: number) => "O" + n;
  const input = inputSchema.parse({
    schemaVersion: "1", outcome: selected.length ? "INCORRECT" : "UNANSWERED",
    question: { type, prompt: topic.prompt, options: topic.options.map((text, i) => ({ ref: ref(i + 1), text })) },
    correctOptionRefs: topic.key.map(ref), selectedOptionRefs: selected.map(ref),
  });
  return { id: "case-" + String(id).padStart(2, "0"), category, input, reviewerOracle: topic.reasoning };
}
export const evaluationCases: CaseRecord[] = [
  ...single.map((topic, i) => makeCase("Single-choice error", topic, [[2],[1],[2],[2]][i], "SINGLE_CHOICE", i + 1)),
  ...multi.map((topic, i) => makeCase("Omitted choices", topic, [topic.key[0]], "MULTIPLE_SELECT", i + 5)),
  ...multi.map((topic, i) => makeCase("Extra choices", topic, i === 0 ? [1,3] : [1,2,3], "MULTIPLE_SELECT", i + 9)),
  ...[single[0], multi[1], single[2], multi[3]].map((topic, i) =>
    makeCase("Unanswered", topic, [], topic.key.length === 1 ? "SINGLE_CHOICE" : "MULTIPLE_SELECT", i + 13)),
  ...ambiguous.map((topic, i) => makeCase("Ambiguity", topic, i === 0 ? [1] : [2], "SINGLE_CHOICE", i + 17)),
];
