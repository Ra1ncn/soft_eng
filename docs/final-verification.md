# Final verification on macOS

The local build was tested on November 30, 2026, on an Apple Silicon Mac with Node 26.13.0 and native PostgreSQL 18.7. The implementation uses the proposed BR-04–07 defaults in the [specification](final-product-spec.md). The observations below apply to this checkout and test environment.

| Area | Evidence |
| --- | --- |
| Build and regression | TypeScript checks passed for client, server and shared packages. The production client built. Vitest reported 190 passing tests across 11 files. |
| Accounts and isolation | Checked password hashing, session creation and rotation, CSRF rejection, logout, revoked cookies, role checks and student/teacher ownership. |
| Publication and submission | Exercised saving an incomplete draft, reopening it, validation on publish, an edit/publish race, join by code and link, grade persistence, and eight competing submissions for one student/quiz in real PostgreSQL. |
| Ordinary-operation load | 20 distinct signed-in students each joined, opened, submitted and fetched a result. In the measured local run all 80 requests succeeded; p95 was 24 ms. These timings apply to that short test on this Mac. |
| Browser behavior | Playwright drove installed Google Chrome at 1280 × 900 and 390 × 844. Verified keyboard sign-in and selection, deadline and key entry, publishing, student draft recovery, confirmation/cancellation, 1 / 2 late grade, per-question feedback, cache reuse after reload, code rejoin and the teacher's matching result. |
| Data continuity | Applied the forward migration to a populated midterm schema. Verified retained selections and receipt, historical grading, unknown original deadline and restricted visibility. Repeated seed preserved existing records. A clean installation retained a submission and the same cached fixture explanation across a full launcher/database restart. |
| Explanation reliability | Verified both wire adapters and response checks with fixtures/local transports. Real PostgreSQL tests covered simultaneous generation, timeout/failure states, at most two explicit retries, late completions, disabled or limited generation, cached content and unchanged grades. |
| Evaluation tooling | Preview enumerates 20 synthetic wrong-answer cases. A loopback transport completed the report-writing workflow, including reuse on a second run. The report includes latency, token data when reported, expected feedback and human review fields. |
| Pending live acceptance | External model access, measured live latency/token costs and the human factual-quality review require the chosen provider and credentials. The independent clean-start check here was automated on this Mac; the course team's own teammate sign-off is still available to record. |

Run the checks described in the [Mac guide](../README.md#development-and-verification). The model evaluation runner requires explicit live configuration to produce an actual live review report.
