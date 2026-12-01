import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router";
import { TeacherQuizList, TeacherResults, JoinResponse } from "@quiz/shared";
import {
  Button,
  ButtonLink,
  Card,
  StatusBadge,
  TextInput,
} from "../components/ui/index.ts";
import { apiFetch } from "../lib/apiFetch.ts";
import { useResource } from "../lib/useResource.ts";
export function dateLabel(value: string | null | undefined) {
  return value
    ? new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(value))
    : "Deadline not recorded";
}
export function lateLabel(value: string) {
  return value === "LATE"
    ? "Late"
    : value === "ON_TIME"
      ? "On time"
      : "Deadline not recorded";
}
export function LoadState({
  error,
  reload,
}: {
  error: string;
  reload: () => void;
}) {
  return (
    <Card>
      <div className="flow" role={error ? "alert" : "status"}>
        <p>{error || "Loading…"}</p>
        {error && (
          <Button variant="secondary" onClick={reload}>
            Try again
          </Button>
        )}
      </div>
    </Card>
  );
}
export function TeacherWorkspace() {
  const { data, error, reload } = useResource(
    "/api/teacher/quizzes",
    TeacherQuizList,
  );
  return (
    <>
      <header className="pageIntro">
        <small>Teacher workspace</small>
        <h1>Your quizzes</h1>
        <p>
          Prepare drafts, share published quizzes, and review your students’
          results.
        </p>
      </header>
      <div className="toolbar">
        <ButtonLink to="/teacher/new">Create a quiz</ButtonLink>
      </div>
      {!data ? (
        <LoadState error={error} reload={reload} />
      ) : (
        <div className="flow">
          {data.quizzes.length === 0 && (
            <Card>
              <p>Your first draft will appear here.</p>
            </Card>
          )}
          {data.quizzes.map((q) => (
            <Card key={q.id}>
              <div className="split">
                <div className="flow compact">
                  <StatusBadge
                    status={q.state === "PUBLISHED" ? "success" : "neutral"}
                  >
                    {q.state === "DRAFT"
                      ? "Draft"
                      : q.state === "PUBLISHED"
                        ? "Published"
                        : "Historical quiz"}
                  </StatusBadge>
                  <h2>{q.title || "Untitled draft"}</h2>
                  <p>
                    {q.deadlineAt
                      ? "Due " + dateLabel(q.deadlineAt)
                      : "No deadline"}
                  </p>
                </div>
                <div className="actionsRow">
                  <ButtonLink
                    variant="secondary"
                    to={"/teacher/quizzes/" + q.id}
                  >
                    {q.state === "DRAFT" ? "Edit draft" : "View quiz"}
                  </ButtonLink>
                  {q.state !== "DRAFT" && (
                    <ButtonLink to={"/teacher/quizzes/" + q.id + "/results"}>
                      View results
                    </ButtonLink>
                  )}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
export function TeacherResultPage() {
  const { quizId } = useParams();
  const { data, error, reload } = useResource(
    "/api/teacher/quizzes/" + encodeURIComponent(quizId!) + "/results",
    TeacherResults,
  );
  if (!data) return <LoadState error={error} reload={reload} />;
  return (
    <>
      <header className="pageIntro">
        <small>Class results</small>
        <h1>{data.title}</h1>
        <p>
          {data.submissions.length}{" "}
          {data.submissions.length === 1 ? "submission" : "submissions"}
        </p>
      </header>
      <Card>
        {data.submissions.length === 0 ? (
          <p>No submissions yet.</p>
        ) : (
          <div className="tableWrap">
            <table className="roster">
              <caption className="srOnly">Student results</caption>
              <thead>
                <tr>
                  <th>Student</th>
                  <th>Score</th>
                  <th>Submitted</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.submissions.map((s) => (
                  <tr key={s.submissionId}>
                    <td>{s.student.name}</td>
                    <td>
                      {s.earnedPoints === null
                        ? "Grade unavailable"
                        : s.earnedPoints + " / " + s.possiblePoints}
                    </td>
                    <td>{dateLabel(s.submittedAt)}</td>
                    <td>{lateLabel(s.lateness)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <div className="toolbar">
        <ButtonLink variant="secondary" to="/teacher">
          Back to workspace
        </ButtonLink>
      </div>
    </>
  );
}
export function JoinForm() {
  const [code, setCode] = useState("");
  const navigate = useNavigate();
  function join(e: FormEvent) {
    e.preventDefault();
    if (code.trim()) navigate("/join/" + encodeURIComponent(code.trim()));
  }
  return (
    <Card>
      <form className="joinForm" onSubmit={join}>
        <TextInput
          label="Join with a quiz code"
          placeholder="Enter access code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          required
        />
        <Button type="submit">Join quiz</Button>
      </form>
    </Card>
  );
}
export function JoinPage() {
  const { code } = useParams();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    apiFetch("/api/quizzes/join", {
      method: "POST",
      body: JSON.stringify({ code }),
    })
      .then((raw) => {
        const q = JoinResponse.parse(raw);
        if (active)
          navigate(
            q.submissionId
              ? "/student/results/" + q.submissionId
              : "/student/quizzes/" + q.quizId,
            { replace: true },
          );
      })
      .catch((e) => {
        if (active)
          setError(
            e instanceof Error ? e.message : "Could not join this quiz.",
          );
      });
    return () => {
      active = false;
    };
  }, [code, navigate, retry]);
  return (
    <>
      <header className="pageIntro">
        <h1>Join quiz</h1>
      </header>
      <LoadState error={error} reload={() => setRetry((v) => v + 1)} />
      <div className="toolbar">
        <ButtonLink variant="secondary" to="/student">
          Back to my quizzes
        </ButtonLink>
      </div>
    </>
  );
}
