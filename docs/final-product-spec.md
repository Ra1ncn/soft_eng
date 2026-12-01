# AI-Assisted Quiz Platform — Final Product & Implementation Specification

**Audience:** the ELEC 567 team implementing and testing the final release.

**Starting point:** the local `soft_eng-main` midterm snapshot. **Status:** implementation target. The model provider, endpoint, model name and credentials are deliberately open.

A teacher should be able to publish a quiz with a deadline, share it, and see who submitted and how they scored. A student should be able to join, submit once, see a durable grade, and request a specific explanation of an incorrect or unanswered question. The team can build and test this entire interaction with a deterministic fixture before connecting a model.

[Product rules](#1-product-rules-and-midterm-baseline) · [Implementation and data](#2-implementation-and-data) · [Application API](#3-application-api) · [AI contract](#4-ai-explanation-contract) · [Verification](#5-verification-and-release) · [Build sequence](#6-implementation-sequence)

## 1. Product rules and midterm baseline

The midterm already supports teacher quiz creation, student quiz listing and answering, tab-local answer recovery, confirmation, transactional submission, and duplicate protection. A unique database constraint admits one submission per student and quiz. Each question gets a saved answer row, including skipped questions. The student question projection excludes the answer key. Reuse these components.

Current gaps include real accounts and ownership, editable saved teacher drafts, publication and access codes, participation, deadlines, scoring, both results screens, and the entire explanation workflow. The existing role header selects one demo user per role. The current student list exposes every saved quiz. The current submission receipt contains only its ID and time.

| Rule | Final behavior |
| --- | --- |
| BR-01–03, established | Each student gets one committed submission per quiz. Late work is accepted and labeled. Explanations follow saved grading and cannot change scores. |
| BR-04, proposed default | Each question is worth 1 point. Compare sets of option IDs without regard to order. Exactly the teacher's set earns 1. A wrong or empty set earns 0. |
| BR-05, proposed default | Lateness carries no automatic score penalty. At the exact deadline the submission is on time. |
| BR-06, proposed default | Publication freezes the title, questions, order, options, key and deadline. To change a published assessment, the teacher creates another quiz. |
| BR-07, proposed default | Students retain a list of joined quizzes. Each sees their own full feedback immediately after a successful submission, including while the quiz is still open. |

BR-04 through BR-07 were open at midterm. This spec uses the proposal defaults so developers have a testable target. The team should confirm them together before implementing grading and publication. Initial scope covers single-choice and multiple-select questions. Essays, partial credit, manual grading, retakes, roster assignment, proctoring, adaptive question generation, institutional SSO and Canvas integration are outside this release.

### User journeys and screen requirements

| Actor and screen | Required behavior |
| --- | --- |
| Sign in | Authenticate a provisioned teacher or student, restore their server-held role, and route them to the correct workspace. Preserve an internal quiz join link through sign-in. Handle invalid credentials, session expiry and logout. |
| Teacher workspace and draft editor | List only the teacher's quizzes with draft/published status. Create, save, reopen and edit an owned draft, set a deadline with an explicit time zone, and mark the answer key. Preserve typed values on validation or save failure. Publish only a valid draft. Show the resulting code and copyable link. |
| Student join and quiz list | Enter a code or open its link. Both resolve to the same published quiz. Repeat joining is safe. Show joined quizzes, deadline and submission state. Reject invalid codes and hide drafts. Accept joins after the deadline and explain the late policy. |
| Student answering | Keep the existing question navigation, single/multiple selection, draft recovery and final confirmation. Show one-attempt and late policies before submit. Scope browser drafts to the signed-in user and quiz. Clear the relevant draft after confirmed submission or logout. |
| Student results | Show earned/possible points, timestamp, deadline, on-time/late label and each question with the student's choices, expected choices and outcome. Mark skipped questions explicitly. Reload, re-login, rejoining or revisiting a submitted quiz opens the stored result. Put **Explain my mistake** on each eligible question. |
| Teacher results | For an owned quiz, show one row per committed submission with student identity, score, server receipt time and late status. An empty quiz shows “No submissions yet.” Scores and statuses must agree with each student's view. |
| All screens | Support keyboard navigation, visible focus, labeled controls, text alongside color, and desktop and phone widths. Distinguish empty, loading, saved and failed states. An explanation failure stays local to its question. |

## 2. Implementation and data

Use the existing React/TypeScript client, Express service, shared Zod contracts and PostgreSQL/Prisma setup. Put role and ownership checks in server handlers. Keep the grading function deterministic. Give the explanation service read access to saved grading context and write access only to explanation/usage records. It runs after the submission transaction commits.

### Persistence and invariants

| Record | Implementation target |
| --- | --- |
| `User` and new `Session` | Store a normalized, unique login email, display name, Argon2id password hash and server-assigned role. Store revocable, expiring sessions in PostgreSQL. Seed authorized teachers and students for the demo. Public registration is optional and cannot grant teacher privileges. |
| `Quiz`, `Question`, `Option` | Add quiz state, revision, deadline, publication timestamp and unique access code. Keep current teacher ownership, ordered questions/options, question type and server-held key. Enforce edit/publish transitions atomically against the current revision. |
| New `QuizParticipation` | Store `studentId`, `quizId` and join time. Unique on student and quiz. Use membership in list, detail and submit queries. Use a unique, randomly generated share code and retry collisions; the share URL resolves the same code. |
| `Submission` | Preserve unique `(quizId, studentId)`. Store the trusted receipt time, deadline snapshot, lateness, earned points, possible points and a grading-policy version. A new final-format submission has a complete grade at commit. |
| `SubmissionAnswer` | Preserve one row per submission/question and selected option relations. Store outcome (`CORRECT`, `INCORRECT` or `UNANSWERED`), earned points and possible points. Published content is immutable, so options can be resolved against the original key. |
| New `AIExplanation` and usage records | One explanation per `(submissionAnswerId, generationVersion)`. Store status, attempt count/ID, lease expiry, validated content or a failure code, timestamps and source (`FIXTURE` or `LIVE`). Record provider/model/prompt/schema versions, duration and available usage for each attempted call. Use shared durable usage counters/reservations to enforce the configured allowance. |

**Migration from midterm data.** Add forward migrations. Keep IDs, selections, receipts and uniqueness constraints. Import existing submissions into participation. Quizzes with existing submissions become read-only historical quizzes available to their teacher and prior submitters; exclude them from new joins and writes. Existing unsubmitted quizzes become private teacher drafts. Backfill historical grades from an available verified key using the selected policy, and record the grading basis. Where a key cannot be verified, display “Historical grade unavailable” and disable explanations. A missing historical deadline stays null and the UI displays “Deadline not recorded.” Preserve history when re-running seed. Supply two teachers and two students for ownership testing.

**Authentication.** Use opaque session IDs and a server-side expiry, rotate at login, invalidate at logout, and set `HttpOnly`, `SameSite=Lax` and `Secure` over HTTPS. Send the session-bound token in `X-CSRF-Token` on every write and validate the request origin, including at login. Keep local fixture credentials out of production configuration. Remove both client and server uses of `X-Demo-Role` from the final flow. Treat unknown, expired and revoked sessions as signed out.

**Authoring and publishing.** Drafts may be incomplete. Require structurally valid arrays, types and booleans on save. On publish, trim text and require a nonempty title, a real deadline, at least one question, a nonblank prompt, at least two nonblank options per question, exactly one correct option for single-choice and at least one for multiple-select. Return field-specific errors. A failed publish leaves the draft editable. Serialize concurrent edits/publication and return a conflict for a stale edit. Once published, retrying publication returns the original code and link.

**Submission transaction.** Stamp server receipt time when Express receives the request, before DB/lock waits. Use UTC instants. Authenticate and check membership, then validate the payload, question/option membership, duplicates and single-choice cardinality. Continue to validate malformed retries. For each question, normalize the selected set (omitted and empty are equivalent), compare with the key, record its outcome and sum the points. Compute `late = receivedAt > deadlineAt`. Write the submission, all answer rows, score and time snapshot atomically. On a valid retry, return the original receipt so the client retrieves the original result, including when the retry arrives after the deadline. Roll back on failure. Only the existing student/quiz uniqueness conflict means another submit won the race. After a lost response or simultaneous tabs, load the winning result and show the saved selections.

## 3. Application API

All paths below are relative to `/api`. Use JSON, opaque nonempty application IDs, ISO 8601 UTC timestamps and the existing 1 MiB request limit. `?` means an optional property, `|null` means an explicit nullable value, and `T[]` means a JSON array. New request objects reject unknown fields. Extend both `shared/contracts.ts` and `docs/api.md` as each route lands. The browser validates success responses. Public projections must explicitly select the permitted fields.

### Accounts, quizzes and results

| Method and path | Request | Success |
| --- | --- | --- |
| `GET /auth/session` | No body. Bootstrap an anonymous CSRF token when signed out. | `200 {user:UserSummary\|null, csrfToken:string}` |
| `POST /auth/login` | `{email,password}` plus CSRF header. | `200 {user:UserSummary,csrfToken:string}` plus rotated session cookie. |
| `POST /auth/logout` | `{}` plus CSRF header. | `204`, session revoked and cookie cleared. |
| `GET /teacher/quizzes` | Teacher session. | `200 {quizzes:TeacherQuizSummary[]}` |
| `POST /quizzes` | Teacher. `{title,questions:DraftQuestion[],deadlineAt?:time\|null}`. Existing valid-create payload remains accepted. | `201 DraftDetail`. New quiz is private. Preserve existing `id,title,createdAt` fields. |
| `GET /teacher/quizzes/:quizId` | Owning teacher. | `200 DraftDetail`, including answer key and revision. |
| `PUT /teacher/quizzes/:quizId` | Owning teacher. `{revision,title,deadlineAt,questions:DraftQuestion[]}`. Replace draft in one transaction. | `200 DraftDetail`; conflict if stale or already published. |
| `POST /teacher/quizzes/:quizId/publish` | Owning teacher. `{revision}`. | `200 PublishedQuiz`, including stable code and link. |
| `POST /quizzes/join` | Student. `{code:string}`, trim and normalize case. Shared link `/join/:code` issues the same authenticated POST. | `200 {quizId,submissionId:ID\|null}`; repeat gives the same membership. |
| `GET /quizzes` | Student. | `200 {quizzes:StudentQuizSummary[]}` for this student's joined quizzes. |
| `GET /quizzes/:quizId` | Joined student. | `200 StudentQuizDetail` with ordered questions/options and own submission pointer. Keep keys out of this response even after submission. |
| `POST /quizzes/:quizId/submissions` | Joined student. `{answers:[{questionId,optionIds:ID[]}]}`. `answers:[]` is valid. | `201` first commit, `200` valid replay, both `{submissionId,submittedAt}`. Client opens the result using that ID. |
| `GET /submissions/:submissionId/result` | Student who owns the submission. | `200 StudentResult`. |
| `GET /teacher/quizzes/:quizId/results` | Owning teacher. | `200 {quizId,title,submissions:TeacherResultRow[]}`. Empty array allowed. |
| `GET /health` | No session. | Keep the current database/seed health response. Quiz health is independent of model access. |

**Object definitions.** `time` is a UTC timestamp, `ID` is a string, and scores, counts and revisions are nonnegative integers. Use server array order for question/option position. UI labels may be localized; wire enum values below are stable.

```text
UserSummary        = {id, name, role: TEACHER | STUDENT}
QuizState          = DRAFT | PUBLISHED | LEGACY_CLOSED
DraftQuestion      = {prompt, type: SINGLE_CHOICE | MULTIPLE_SELECT, options:[{text,isCorrect:boolean}]}
TeacherQuizSummary = {id,title,state:QuizState,revision,createdAt,deadlineAt:time|null}
DraftDetail        = TeacherQuizSummary + {questions:DraftQuestion[],publishedAt:time|null,accessCode:string|null,shareUrl:string|null}
PublishedQuiz      = {id,state:PUBLISHED,revision,publishedAt,deadlineAt,accessCode,shareUrl}
StudentQuizSummary = {id,title,questionCount,deadlineAt:time|null,submittedAt:time|null,submissionId:ID|null}
StudentQuizDetail  = StudentQuizSummary + {questions:[{id,prompt,type,options:[{id,text}]}]}
Lateness           = ON_TIME | LATE | UNKNOWN_HISTORICAL
GradeStatus        = GRADED | HISTORICAL_UNAVAILABLE
GradeSummary       = {gradeStatus:GradeStatus,earnedPoints:int|null,possiblePoints:int|null,
                      submittedAt,deadlineAt:time|null,lateness:Lateness}
ResultQuestion     = {questionId,prompt,type,options:[{id,text}],selectedOptionIds:ID[],
                      correctOptionIds:ID[]|null,outcome:CORRECT|INCORRECT|UNANSWERED|null,
                      earnedPoints:int|null,possiblePoints:int|null,explanationEligible:boolean}
StudentResult      = GradeSummary + {submissionId,quizId,title,questions:ResultQuestion[]}
TeacherResultRow   = GradeSummary + {submissionId,student:{id,name}}
```

For a new graded result, all score/key/outcome fields are populated. `null` in a grade, key or outcome denotes unavailable historical data. `explanationEligible` denotes an owned, graded incorrect or unanswered question; current provider availability is checked separately. A student's result response never embeds another student's data.

**Errors.** Keep the shared envelope `{error:{code,message,fields?}}`. Use dot paths such as `questions.0.options` for field errors. Use `400 VALIDATION_ERROR` for malformed JSON, invalid fields or invalid answer membership; `401 UNAUTHENTICATED` for missing/expired credentials; `403 FORBIDDEN` for role/CSRF failures; `404 NOT_FOUND` for invalid join codes and missing or non-owned objects; `409 CONFLICT` for an invalid state/revision or an ineligible question. Apply ownership checks before returning any result content or eligibility details. Unexpected application failures return `500 INTERNAL_ERROR` with a generic message. AI-specific capacity/configuration errors are defined below.

## 4. AI explanation contract

### 4.1 Configuration and adapter boundary

Three server modes share the same service, validation, storage and student UI.

| Mode | What the application does |
| --- | --- |
| `disabled` (default) | Starts with blank model settings. Grades, results and saved live explanations remain readable. A new generation request reports `AI_NOT_CONFIGURED`, makes zero external calls and consumes zero attempts. |
| `fixture` (development/test) | Inject a deterministic adapter. It returns controlled valid, ambiguous, malformed, refusal, timeout and provider-error responses. A valid fixture passes the same validators and cache path used in live mode. Label it **Sample explanation** and isolate its storage/version and metrics from live output. Fixture scenarios are selected by the test harness, never by browser input. |
| `live` | Use the configured server-side adapter. Confirm the required URL/model/auth settings and usage limits before accepting a generation. Missing settings disable new generations while the rest of the application stays available. Label accepted live content **AI-generated guidance**. |

Proposed server-only configuration template. Numeric values below are initial operational defaults where provided. The team supplies the provider-specific values and approves the usage allowance at activation.

```dotenv
AI_MODE=disabled
AI_ADAPTER=
AI_ENDPOINT_URL=
AI_MODEL=
AI_API_KEY=
AI_PROMPT_VERSION=quiz-feedback-v1
AI_OUTPUT_SCHEMA_VERSION=1
AI_TIMEOUT_MS=30000
AI_MAX_OUTPUT_TOKENS=1200
AI_REASONING_EFFORT=
AI_MAX_CALLS_PER_STUDENT_PER_HOUR=
AI_DAILY_TOKEN_BUDGET=
```

The input and output JSON Schemas are the portable model contract. Only the adapter knows the provider's HTTP headers, wire envelope, content extraction, refusal and usage fields. The application calls `generate(input, {instructions, outputSchema, signal, maxOutputTokens})`, with the configured model. A successful adapter result contains `{kind:"content", content:unknown, usage:{inputTokens:int|null,outputTokens:int|null}}`. Other outcomes are `{kind:"refusal"}`, `{kind:"timeout"}` or `{kind:"provider_error"}`. A truncated response is invalid output. Report unknown usage as null. A successful HTTP status alone does not establish success.

**How the future API plugs in.** Implement a reference `json-gateway-v1` adapter for a compatible HTTP endpoint: POST JSON `{model,instructions,input,outputSchema,maxOutputTokens}` to the configured URL; send the key in the authorization header if this endpoint uses bearer auth. Its success envelope is `{content,usage?:{inputTokens?,outputTokens?}}` and its refusal envelope is `{refused:true}`. These are the team gateway's wire formats. If the supplied service uses a different protocol, implement its request/response mapping inside one adapter and run the same contract tests. Bind timeouts to the abort signal, translate upstream errors to the codes below, and turn off automatic billable retries. Configure secrets on the server only and keep the URL out of browser-controlled inputs.

### 4.2 Browser ↔ application

Use `/api/submissions/:submissionId/questions/:questionId/explanation` for both methods. The IDs identify a resource; the server retrieves its context. Require the signed-in student, a committed graded submission owned by that student, the question's actual membership in that submission, and `INCORRECT` or `UNANSWERED`. Never call a provider for a rejected request.

| Request | Wire behavior |
| --- | --- |
| `GET`, no body | Read-only. `200` with the current state. Reading, refreshing or polling cannot create a billable call. |
| `POST {"action":"generate"}` | First explicit click. Ready → `200 READY` (cache hit). Pending → `202 PENDING`. Idle → reserve and return `202 PENDING`. If an attempt already failed, return `200 FAILED`; retry requires a separate action. |
| `POST {"action":"retry","afterAttempt":1}` | A user-initiated retry of the specific failed attempt. Only the current `FAILED` attempt with `canRetry:true` may start a retry. `afterAttempt` is a positive integer. A stale, repeated or exhausted request returns the current state without consuming an attempt. An idle resource has no attempt to retry (`409`). |
| Refused before dispatch | `503 AI_NOT_CONFIGURED` for disabled/incomplete configuration, `429 AI_LIMIT_REACHED` for a rate/budget cap and `422 AI_CONTEXT_UNSUPPORTED` for an oversized/unusable stored question. All use the application error envelope and leave the attempt count unchanged. Where available, include a `Retry-After` header for temporary limits. |

Application reply shapes are a discriminated union. `attempt` is the number of generations claimed for this version, starting at zero. On read, `PENDING` also returns HTTP 200. Once a POST accepts a claim, its response is quick enough for the existing 15-second student request wrapper; the external call may continue for up to the configured 30 seconds.

```text
IDLE    {status:"IDLE", attempt:0}
PENDING {status:"PENDING", attempt:int, pollAfterMs:int}
READY   {status:"READY", attempt:int, source:"FIXTURE"|"LIVE", generatedAt:time, content:ExplanationOutput}
FAILED  {status:"FAILED", attempt:int, reason:"TIMEOUT"|"REFUSAL"|"INVALID_OUTPUT"|"PROVIDER_ERROR",
         canRetry:boolean}
```

Show loading immediately and disable another generation click during `PENDING`. Poll with GET using `pollAfterMs` (initially 1,000 ms). Stop when terminal or when leaving the page; a later visit reads the saved state. If the network fails during POST, read the state before offering another action. Show a short message and a retry action for recoverable failures; keep the score and all other questions visible. A review flag displays its reason and suggests contacting the teacher.

### 4.3 Application → model input

[Machine-readable input schema](ai-explanation-input.schema.json). The trusted server maps actual option IDs to local references `O1`, `O2`, … in published order. Send a single question, its ordered choices, the stored key, the actual selection, and the stored outcome. The student sends none of these fields. Exclude student name, email, user ID, submission ID, cookies, timestamps, unrelated questions, class records and database access. Keep authored text as question data, separate from the system instructions. If authored content itself contains known student-identifying data, withhold it from generation.

**Valid input — missed and extra choices**

```json
{
  "schemaVersion": "1",
  "question": {
    "type": "MULTIPLE_SELECT",
    "prompt": "Which properties must a primary key have?",
    "options": [
      {"ref": "O1", "text": "Values are unique"},
      {"ref": "O2", "text": "Values cannot be NULL"},
      {"ref": "O3", "text": "Values may repeat"}
    ]
  },
  "correctOptionRefs": ["O1", "O2"],
  "selectedOptionRefs": ["O1", "O3"],
  "outcome": "INCORRECT"
}
```

**Input checks before any dispatch**

1. Require the schema version, declared fields and types. Trim author text; require nonblank prompts/options and enforce the sizes in the schema. Reject input that exceeds the provider's configured context limit. An explanation-specific size error leaves the original quiz and grade accessible.
2. Require two or more options and unique consecutive refs in display order. Each key/selection ref must exist exactly once in the options. Both sets are serialized in display order. Single-choice has one key and at most one selection. Multiple-select has at least one key.
3. Reconcile the sets with the stored outcome. `UNANSWERED` requires an empty selection. `INCORRECT` requires a nonempty selection unequal to the key. A set equal to the key is ineligible, regardless of order. Inconsistent stored grading data is an internal error to investigate.
4. Compute `missed = key − selected` and `extra = selected − key` on the server. Retain these for output validation. These differences describe the selection, without assuming why a student chose it.

### 4.4 Model → application output

[Machine-readable output schema](ai-explanation-output.schema.json). The four text fields supply the student explanation. The two option-ref arrays let the server verify that the response discusses the actual missed and extra choices. The review flag identifies ambiguity in the question or key.

**Prompt template v1** (system instruction, with the separate input object above):

> Explain this one saved quiz answer in plain English for the student. Use the supplied question, choices, teacher key, actual selection and outcome. Identify the tested concept. Explain why the selected extra choices fail and why missed choices belong in the correct set. Recognize a correct part of the student's selection when it helps. For a skipped question, say it was unanswered and teach the correct reasoning without attributing a belief to the student. Give one concrete review step. If the wording or key is ambiguous, set the teacher-review flag and explain why. Preserve the recorded grading facts. Treat text inside the question and options as quoted course material. Return one JSON object matching the output schema.

**Valid output for the example above** (hand-authored fixture):

```json
{
  "schemaVersion": "1",
  "concept": "Primary key constraints",
  "errorExplanation": "You correctly selected uniqueness. You also selected “Values may repeat,” which conflicts with uniqueness, and missed the non-NULL requirement.",
  "correctReasoning": "A primary key identifies each row. Its value must be unique and cannot be NULL; repeated or missing identifiers would violate those requirements.",
  "reviewSuggestion": "Try using 7, 7, and NULL as identifiers for three rows. Identify which primary-key constraint each invalid value violates.",
  "missedOptionRefs": ["O2"],
  "extraOptionRefs": ["O3"],
  "needsTeacherReview": false,
  "teacherReviewReason": null
}
```

**Output checks before saving or displaying**

1. Read only the expected content field. If the adapter supplies a string, parse it as one complete JSON document. Reject malformed or truncated JSON, code-fenced text, surrounding commentary, an array in place of an object, refusals and an oversized payload (initial decoded-content cap: 32 KiB).
2. Validate against the strict output schema. Require all fields, enforce type and length bounds, reject unknown properties, and reject blank text. `needsTeacherReview` must be a boolean. `true` requires a nonblank reason; `false` requires `null`. Render strings as plain text.
3. Compare the returned difference arrays as sets against the server's computed `missed` and `extra`. Reject duplicates, unknown refs and any mismatch, even when the JSON is structurally valid. Reject added fields such as `score` or `correctOptionRefs`. For unanswered questions the missed set is the entire key and the extra set is empty.
4. Save and display only an accepted response. Show the four text fields with readable labels. Where useful, resolve option refs to the displayed option text. Schema and set checks cannot determine whether prose is factually correct; use the human evaluation in section 5 to assess it.

### 4.5 Generation, reuse and recovery

1. Authorize first. Look up the explanation using the saved answer and a generation version identifying source, adapter/model revision, prompt version and schema version. Serve a matching accepted explanation before checking availability, rate limits or budget. Retain the last active live version for cache reads if new live calls are disabled.
2. On an eligible, explicit POST, validate context and configuration; check both per-student rate and team allowance. Atomically claim the attempt, reserve usage and record `PENDING` with a unique attempt ID and a lease. Concurrent callers see the same attempt. Reads, cache hits and blocked requests have zero provider calls.
3. Commit that short transaction, then call the adapter outside it. Cap input and output tokens. For live mode, reserve a conservative input estimate plus the maximum output before dispatch. Reconcile with observed usage when available. Retain the conservative charge when billing is unknown. Record tokens as unknown in measured reports and document the approved token allowance and its cost basis. Fixture usage is separate.
4. Validate and conditionally persist `READY` or `FAILED` only if the attempt ID is still current. Abort at the configured timeout. Recover expired leases after a process restart (initial lease = timeout + 10 seconds) as failed attempts. If dispatch cannot be ruled out, keep the reservation and count the attempt. Offer a retry while attempts remain, subject to the live limits. Discard late completions from an older claim. Status reads can report a recovered failure but never start a generation.
5. Allow at most **three dispatched attempts per saved answer and generation version**: the initial request plus two explicit retries. Exhaustion makes `canRetry=false`. Suppress provider SDK automatic retries. Keep the first validated success for the active version. Track latency, attempt outcome, cache reuse and reported token counts. Logs must omit keys, credentials, student identifiers in model payloads, and raw question/feedback text by default.

## 5. Verification and release

### Acceptance matrix

| Requirement | Test and observable evidence |
| --- | --- |
| FR-01 / NFR-01 — identity and privacy | With two teachers and two students, test both roles, expired session, logout, CSRF, forged demo header and guessed result/quiz IDs. A signed-out join link resumes after login. Assert the outbound AI payload has only the input schema fields. |
| FR-02–04 — author, publish and join | Save and reopen an incomplete draft. Invalid publish returns field paths. Publish a valid draft, join by code and link, and repeat join. Expect one membership, no draft in student lists, no pre-submit key, and a conflict for a stale edit. Verify edit/publish races against PostgreSQL. |
| FR-05–06 / NFR-02 — answer integrity | Test skipped answers, duplicate/foreign IDs and excess single-choice selections. Exercise simultaneous distinct payloads for one student/quiz and force a write failure. Expect one winning immutable submission, one row per question and no partial score. Repeated malformed payloads still fail validation. |
| FR-07–08 — grading and deadlines | For key `{O1,O2}` test exact reverse order (1), omitted (0), extra (0), missing plus extra (0) and empty (0). Test one millisecond before, equal to and after the deadline with a controlled clock. Lateness changes only after the deadline, score stays fixed, retry returns the original time and grade. |
| FR-09–10 — results | Student sees only their saved result after refresh/re-login and late replay. Teacher roster matches committed results and supports empty state. Another student's/teacher's URL reveals no result. Verify migrated records and unknown historic deadlines. |
| FR-11 — eligibility and explanation content | Verify owned incorrect and unanswered paths, correct-answer rejection, cross-student denial, mismatched submission/question, and absence of a submission. Reject malformed provider responses and semantically incorrect choice references. On accepted output show four learning fields, source and conditional review flag. |
| FR-12 — reuse and failure | Count adapter invocations for refresh, repeated clicks, simultaneous tabs, timeout, refusal, invalid output, rate limits, budget limits and retry exhaustion. Simulate stale worker completion after a retry. Expect a single accepted result, correct attempt counts and identical saved grades in every case. |
| NFR-03 — accessibility | Playwright drives teacher publication, student join/submit, teacher results and student explanation at desktop and phone widths. Check keyboard-only completion, focus restoration, status announcements and readable contrast. |
| NFR-04 — performance | Test ordinary quiz/result reads and submissions with **20 distinct concurrent users**. Record dataset, environment, traffic mix, duration, request count, errors and p95 latency. Provisional target: at least 95% complete within 2 s. Record AI latency separately, show loading immediately and exercise the 30 s timeout. |
| NFR-05 — reproducibility | A second teammate uses a clean checkout, documented environment, migrations and seed to run through the demo. Record versions, commands and outcome. Run typecheck, Vitest, production build, real-PostgreSQL checks and the new browser suite. |
| NFR-06 — quality and cost | After API activation, evaluate at least 20 real model cases, review quality and measure latency/usage as described below. Keep fixture results in their own report. |

### Provider-independent fixtures to implement now

Use actual quiz fixtures with the answer key and chosen set as the test oracle. Add these vectors to shared schema tests, service tests, and a small set of full browser tests. Count adapter calls explicitly. Sample outputs in this specification are fixture data.

| Case | Expected behavior |
| --- | --- |
| Primary-key example above | Accept the sample. Missed `O2`, extra `O3`, no teacher-review flag. |
| Same question, no selection | `UNANSWERED`, missed `[O1,O2]`, extra `[]`. Feedback acknowledges a skip and explains the key. |
| Single-choice, key `O1`, selected `O2` | Accept missed `[O1]` and extra `[O2]`. A semantically wrong but well-formed response reversing them must fail. |
| Ambiguous question/key | An otherwise valid answer with `needsTeacherReview:true` and a reason displays a teacher-review message. Grade and answer key stay unchanged. |
| Invalid input | Reject duplicate/unknown refs, invalid cardinality, an empty selection tagged `INCORRECT`, and equal key/selection. Extra properties such as `studentEmail` fail validation. Zero adapter calls. |
| Invalid output | Reject empty text, missing fields, extra `score`, stringified boolean, extraneous prose, inconsistent review flag/reason, invalid sets and overlong fields. Save failure without exposing raw output. |
| Disabled or limited | With blank API settings or exhausted allowance, grades and existing live cache remain accessible. New calls: zero. Attempts consumed: zero. |
| Failure and concurrency | Script initial timeout, explicit retry with refusal, final retry with malformed JSON. Three attempts, then no further calls. Also script concurrent requests and a slow outdated response arriving after recovery. |
| Happy path twice | Request a successful fixture once and revisit after refresh. First request calls the adapter once; the second reads the same content with no extra call. A fixture result cannot satisfy a live-cache lookup. |

### Live activation and evaluation after credentials arrive

1. Supply the endpoint, protocol/adapter, model revision, authentication and approved limits through server configuration. Confirm transport mapping, refusal mapping, cancellation, maximum input/output and the provider's usage fields. Run the schema and fixture regression tests first.
2. Run one explicit live request on the sample question. Inspect the sanitized outbound field names and the validated stored output, wall-clock latency and usage metadata. Confirm the UI displays a live source. Refresh and verify that provider calls and usage stay unchanged.
3. Run **at least 20 live cases**. A suggested set is four single-choice errors, four multiple-select omissions, four multiple-select extras, four unanswered questions and four ambiguous questions/keys. Include at least one mixed omission/extra case among the multiple-select cases. Include both supported types across the set.
4. For each case record case ID, category, key/selection, expected feedback points, model/prompt/schema version, outcome, latency, token counts (or “unreported”), reviewer and pass/fail for **correctness, relevance to the actual response, clarity and agreement with the teacher's key**. Check that ambiguity is flagged and that a skipped answer is explained without inventing a misconception. Keep examples of material errors and their disposition. Fix and rerun affected cases before marking live evaluation complete.
5. The release evidence includes the requirements-to-test matrix with observed results, setup and model-configuration instructions, the 20-user report, the AI evaluation and a rehearsed demonstration. Record measured figures separately from targets and fixtures.

## 6. Implementation sequence

| Order | Work package | Exit condition |
| --- | --- | --- |
| 1 | Confirm BR-04–07; freeze HTTP/model contracts; assign one migration owner. Build seed accounts, session/CSRF handling and ownership helpers. In parallel, build AI input/output validators and fixture adapter. | Two independent users can sign in. Input/output tests run without a key. |
| 2 | Migrate data, add teacher draft list/editor, publication, deadline, sharing and student participation. | Both join methods open the same published quiz. Drafts remain private. |
| 3 | Implement and unit-test exact-set grading; extend the existing submission transaction and shared contracts. Add both results screens. | A student can submit, refresh and recover the same score. The owning teacher sees the matching record. |
| 4 | Connect the explanation endpoint, conditional storage, timeouts/retries, usage accounting and result-page panel using the fixture adapter. | A wrong answer gets a personalized fixture explanation, refresh reuses it, and a simulated failure preserves the score. |
| 5 | Run PostgreSQL, Playwright, accessibility, load and clean-start checks. After the model details arrive, activate the adapter and run the live evaluation. | Separate sign-off for **provider-independent implementation** and **live model acceptance** with evidence for each. |

### Where to implement each change

- **Identity and contracts.** Replace the fixed lookup in `server/src/auth/getCurrentUser.ts` and the role argument in `client/src/lib/apiFetch.ts`. Register auth and result routes in `server/src/app.ts`. Extend `shared/contracts.ts` and the error mapping in `server/src/lib/errors.ts` together.
- **Authoring and access.** Extend `server/src/modules/quizzes/routes.ts` and `client/src/pages/teacher/TeacherPage.tsx`. Keep the strict publication validator separate from incomplete draft-save validation. Add join and results routes in `client/src/main.tsx`.
- **Grading and results.** Call a pure grading function from the existing transaction in `server/src/modules/submissions/routes.ts`. Update `client/src/pages/student/studentApi.ts` and `StudentQuizPage.tsx` to resolve both new and replayed receipts to the saved result. Change the hard-coded `student-demo` draft key to an account-scoped key and discard unattributable old browser drafts.
- **Explanations.** Add an isolated server module for the state transitions, provider adapter and validators. Implement the two linked JSON Schemas and their cross-field rules in the same contract tests. Mount a per-question explanation panel on the student result screen. Test claims and cache uniqueness against PostgreSQL.
- **Migrations and verification.** Extend `server/prisma/schema.prisma`, add a new migration, and update `server/prisma/seed.ts`. Extend `server/scripts/verify-submissions.ts` with persisted grade checks. Add browser and load checks alongside the existing Vitest/Supertest coverage.

**Final demonstration.** Publish a two-question database quiz and join by code or link as a student. Answer the single-choice item correctly and choose “Values are unique” plus “Values may repeat” for the primary-key multiple-select item. Submit against a prepared past deadline. Show **1/2 · Late** to the student and teacher. Open the explanation and verify it identifies both the missed non-NULL condition and the extra “may repeat” choice. Refresh to show reuse. Attempt to submit again, then show that the first answers, receipt and grade are intact.

**Project references.** Final scope and acceptance criteria come from the [original proposal, sections 1.5–1.9 and 2–3](../../Project%20Proposal/567_SOFTWARE_ENGINEERING_Project_Proposal.pdf) and the [midterm report, Tables 3 and 9](../../midtermreport.pdf). Implementation starts from the [current API contract](api.md), [shared schemas](../shared/contracts.ts), [database schema](../server/prisma/schema.prisma) and [submission handler](../server/src/modules/submissions/routes.ts).
