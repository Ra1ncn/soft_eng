import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router";
import { ExplanationState, StudentResult } from "@quiz/shared";
import {
  Button,
  ButtonLink,
  Card,
  Disclosure,
  ReviewOption,
  StatusBadge,
} from "../../components/ui/index.ts";
import { apiFetch } from "../../lib/apiFetch.ts";
import { useResource } from "../../lib/useResource.ts";
import { dateLabel, lateLabel, LoadState } from "../Workspace.tsx";
import styles from "./StudentPage.module.css";

function Explanation({ path }: { path: string }) {
  const [state, setState] = useState<ExplanationState | null>(null),
    [error, setError] = useState("");
  const [busy, setBusy] = useState(false),
    [refresh, setRefresh] = useState(0);
  const read = useCallback(
    async (signal: AbortSignal) => {
      const next = ExplanationState.parse(await apiFetch(path, { signal }));
      if (!signal.aborted) {
        setState(next);
        setError("");
      }
    },
    [path],
  );
  useEffect(() => {
    const controller = new AbortController();
    read(controller.signal).catch((e) => {
      if (!controller.signal.aborted) setError(e.message);
    });
    return () => controller.abort();
  }, [read, refresh]);
  useEffect(() => {
    if (state?.status !== "PENDING" || error) return;
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        read(controller.signal).catch((e) => {
          if (!controller.signal.aborted) setError(e.message);
        }),
      state.pollAfterMs,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [state, error, read]);
  async function request() {
    if (busy || !state) return;
    setBusy(true);
    setError("");
    try {
      const payload =
        state.status === "FAILED"
          ? { action: "retry", afterAttempt: state.attempt }
          : { action: "generate" };
      const data = await apiFetch(path, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setState(ExplanationState.parse(data));
    } catch (e) {
      const message =
        e instanceof Error ? e.message : "Could not request feedback.";
      try {
        const latest = ExplanationState.parse(await apiFetch(path));
        setState(latest);
        if (latest.status !== "PENDING" && latest.status !== "READY")
          setError(message);
      } catch {
        setError(message);
      }
    } finally {
      setBusy(false);
    }
  }
  if (state?.status === "READY") {
    const f = state.content;
    return (
      <section className="explanation" aria-label="Explanation">
        {/* Folding keeps the saved explanation in the page, so reopening makes no new request. */}
        <Disclosure
          className={styles.guidanceToggle}
          summary={
            state.source === "LIVE"
              ? "AI-generated guidance"
              : "Sample explanation"
          }
        >
          <div className="flow compact">
            <h3>{f.concept}</h3>
            <p>
              <strong>What went wrong</strong>
              <br />
              {f.errorExplanation}
            </p>
            <Disclosure summary="Correct reasoning" defaultOpen={false}>
              <p>{f.correctReasoning}</p>
            </Disclosure>
            <p>
              <strong>Review suggestion</strong>
              <br />
              {f.reviewSuggestion}
            </p>
            {f.needsTeacherReview && (
              <p>
                <strong>Ask your teacher to review this question.</strong>{" "}
                {f.teacherReviewReason}
              </p>
            )}
          </div>
        </Disclosure>
      </section>
    );
  }
  return (
    <div className="flow compact" aria-live="polite">
      {error && (
        <p role="alert" className="errorLine">
          {error}
        </p>
      )}
      {state?.status === "FAILED" && (
        <p>
          Explanation unavailable (
          {state.reason.toLowerCase().replaceAll("_", " ")}).{" "}
          {state.canRetry
            ? "You can try again."
            : "The attempt limit has been reached."}
        </p>
      )}
      {state?.status === "PENDING" && !error && (
        <p role="status" className={styles.pending}>
          <span className={styles.spinner} aria-hidden="true" />
          Preparing your explanation…
        </p>
      )}
      {(!state || state.status === "PENDING") && error && (
        <Button
          variant="secondary"
          onClick={() => {
            setError("");
            setRefresh((v) => v + 1);
          }}
        >
          Check status
        </Button>
      )}
      {(state?.status === "IDLE" ||
        (state?.status === "FAILED" && state.canRetry)) && (
        <Button
          variant="secondary"
          onClick={request}
          loading={busy}
          loadingLabel="Requesting…"
        >
          {state.status === "FAILED"
            ? "Retry explanation"
            : "Explain my mistake"}
        </Button>
      )}
    </div>
  );
}

export function ResultsPage() {
  const { submissionId } = useParams();
  const { data, error, reload } = useResource(
    "/api/submissions/" + encodeURIComponent(submissionId!) + "/result",
    StudentResult,
  );
  if (!data) return <LoadState error={error} reload={reload} />;
  return (
    <>
      <header className="pageIntro">
        <small>Your result</small>
        <h1>{data.title}</h1>
      </header>
      <div className="flow">
        <Card className="scoreCard">
          <div>
            <small>Final score</small>
            <h2>
              {data.earnedPoints === null
                ? "Historical grade unavailable"
                : data.earnedPoints + " / " + data.possiblePoints}
            </h2>
          </div>
          <div>
            <StatusBadge
              status={data.lateness === "LATE" ? "warning" : "neutral"}
            >
              {lateLabel(data.lateness)}
            </StatusBadge>
            <p>Submitted {dateLabel(data.submittedAt)}</p>
            <p>
              {data.deadlineAt
                ? "Due " + dateLabel(data.deadlineAt)
                : "Deadline not recorded"}
            </p>
          </div>
        </Card>
        {data.questions.map((q, i) => {
          const correctIds = q.correctOptionIds;
          return (
            <Card key={q.questionId}>
              <div className={styles.group}>
                <div className={styles.cardHeading}>
                  <h2>
                    <span className={styles.visuallyHidden}>Question </span>
                    {i + 1}.
                  </h2>
                  <StatusBadge
                    status={
                      q.outcome === "CORRECT"
                        ? "success"
                        : q.outcome === "INCORRECT"
                          ? "error"
                          : "neutral"
                    }
                  >
                    {q.outcome === "CORRECT"
                      ? "Correct"
                      : q.outcome === "INCORRECT"
                        ? "Incorrect"
                        : q.outcome === "UNANSWERED"
                          ? "Unanswered"
                          : "Grade unavailable"}
                  </StatusBadge>
                </div>
                <h3 className={styles.prompt}>{q.prompt}</h3>
                {q.outcome === "UNANSWERED" && (
                  <p className={styles.hint}>You didn’t answer this question.</p>
                )}
                {correctIds === null && (
                  <p className={styles.hint}>
                    The answer key isn’t available for this quiz.
                  </p>
                )}
                <ul className={`${styles.options} ${styles.reviewList}`} aria-label="Answer review">
                  {q.options.map((o) => (
                    <ReviewOption
                      key={o.id}
                      type={q.type === "SINGLE_CHOICE" ? "radio" : "checkbox"}
                      label={o.text}
                      selected={q.selectedOptionIds.includes(o.id)}
                      correct={correctIds === null ? null : correctIds.includes(o.id)}
                    />
                  ))}
                </ul>
                {q.explanationEligible && (
                  <Explanation
                    path={
                      "/api/submissions/" +
                      encodeURIComponent(submissionId!) +
                      "/questions/" +
                      encodeURIComponent(q.questionId) +
                      "/explanation"
                    }
                  />
                )}
              </div>
            </Card>
          );
        })}
        <div>
          <ButtonLink variant="secondary" to="/student">
            Back to my quizzes
          </ButtonLink>
        </div>
      </div>
    </>
  );
}
