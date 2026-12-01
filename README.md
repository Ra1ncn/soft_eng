# Quiz Studio

Quiz Studio is the ELEC 567 quiz platform for teachers and students. It runs locally on a Mac with a React interface, an Express API and a persistent PostgreSQL database.

See the [illustrated user manual · 中英使用手册](docs/user-manual.md) for a guided teacher and student walkthrough.

## Open on this Mac

Double-click **Start Quiz Studio.command** in Finder. The launcher opens **http://127.0.0.1:5670** in your browser. Keep its Terminal window open while you work. Double-click **Stop Quiz Studio.command** to stop the local app and database. Starting it again preserves your quizzes, submissions, scores and explanations.

| Account | Email | Local starter password |
| --- | --- | --- |
| Teacher | teacher@example.test | QuizStudio2026! |
| Student | student@example.test | QuizStudio2026! |

A second pair, `teacher2@example.test` and `student2@example.test`, uses the same initial password. If you use both roles at once, open the teacher account in a regular browser window and the student account in a private window. Tabs in a browser profile share the same signed-in account.

**Try a quiz.** Sign in as the student. Open **Database fundamentals** (join code `QUIZDEMO`). To see the sample explanation, choose **Primary key** on question 1 and **Values are unique** plus **Values may repeat** on question 2. Confirm submission to get **1 / 2**, then click **Explain my mistake**. This sample quiz is already joined for the first student. Each account gets one submission per quiz.

**Make your own.** Sign in as a teacher, choose **Create a quiz**, add questions and mark each answer key. Save an unfinished draft or set a deadline and publish. Give the code or link to a student in another browser profile on this Mac. The student joins, answers and submits. Open **View results** in the teacher workspace to see the score, receipt time and late status. The local launcher binds to loopback, so its share links work on the Mac hosting the app.

## Local installation and data

The launcher uses Node 26.13.0 installed under `.quiz-tools/`, the locked npm dependencies in `node_modules/` and native PostgreSQL 18 in `.quiz-local/postgres/`. This machine has the dependencies installed. On a new Mac, have `npm` available and allow Internet access on the first launch to download them. Routine launches use the installed copies. Docker is optional for alternate developer setups.

The first launch generates a private `.env.mac` with a random database password, then applies the checked-in migrations and provisions the local accounts and sample quiz. Subsequent launches apply pending migrations and retain existing records and passwords. For a new installation, a `QUIZ_DEMO_PASSWORD` value in the launch configuration overrides the starter password during initial provisioning. Keep the settings and database folder together. To back them up, stop the app first and copy both `.env.mac` and `.quiz-local/postgres/` to a private backup.

## Use a model API

The Mac installation starts in **fixture mode**. Its **Sample explanation** is deterministic and makes zero external requests. It can explain the missed and extra choices using the teacher's key. For a live model:

1. Stop Quiz Studio and open `.env.mac` in a text editor (in Finder, Command–Shift–Period reveals hidden files).
2. Set `AI_MODE=live` and choose one adapter. `chat-completions-v1` accepts the full URL of a compatible chat-completions endpoint. `json-gateway-v1` accepts the project-specific gateway wire format documented in the specification.
3. Fill in `AI_ENDPOINT_URL`, `AI_MODEL` and the server-side `AI_API_KEY`. Set positive integer limits for `AI_MAX_CALLS_PER_STUDENT_PER_HOUR` and `AI_DAILY_TOKEN_BUDGET`. Optionally, for `chat-completions-v1` with a reasoning model, set `AI_REASONING_EFFORT` (for example `low`) to send `reasoning_effort` for faster replies; leave it blank to omit the parameter. Choose these based on the provider's pricing and your own budget. The adapter reserves input plus maximum output before it dispatches a request.
4. Start the app, reopen a saved incorrect answer and click **Explain my mistake**. Accepted live responses are labeled **AI-generated guidance**. Reopening that explanation reuses the saved result. The timeout defaults to 30 seconds. The app allows up to two explicit retries after a failed attempt.
5. To turn generation off, set `AI_MODE=disabled` and restart. Quizzes and grading continue to work.

The chat-completions adapter sends non-streaming text messages with `response_format: {"type":"json_object"}` and `max_completion_tokens`. Remote endpoints must support HTTPS; a local model server may use loopback HTTP. Both adapters use the same server-side [input](docs/ai-explanation-input.schema.json) and [output](docs/ai-explanation-output.schema.json) contracts. A different model protocol needs its own adapter. Model settings belong only on the server. The live-quality evaluation requires your actual model and a human reviewer.

## Development and verification

From the project directory on the configured Mac:

```bash
export PATH="$PWD/.quiz-tools/node_modules/.bin:$PATH"
npm run build
npm test
npm run test:browser
npm run test:explanations:db
npm run test:submissions:db
npm run evaluate:ai -- --preview
```

- `test:browser` uses Playwright with installed Chrome on macOS, builds and starts an isolated instance, and tests desktop and mobile-width workflows. It leaves the starter student's attempt available.
- `test:explanations:db` uses a disposable PostgreSQL cluster to exercise authentication, feedback persistence, concurrent clicks, bounded retries and usage limits.
- `test:submissions:db` requires a running, migrated database (the Mac app works). It creates temporary accounts and quizzes, tests transactions and 20 distinct concurrent users, then cleans up its fixtures.
- `evaluate:ai -- --preview` shows the 20 cases offline. With the Mac app running and live configuration in place, `npm run evaluate:ai` requests real explanations and writes a reviewer report under `output/ai-evaluation/`. This uses the configured model allowance. Complete the factual correctness, relevance, clarity and answer-key agreement ratings in that report.

For hot reload using your own PostgreSQL, copy `.env.example` to `.env`, configure the database URL and ports, then run `npm ci`, `npx prisma migrate deploy`, `npm run db:seed` and `npm run dev`. The existing `compose.yaml` provides a developer database if you have Docker. The Mac launcher always uses `.env.mac` for its local connection.

See the [product specification](docs/final-product-spec.md), [current HTTP contract](docs/api.md), and [verification record](docs/final-verification.md).
