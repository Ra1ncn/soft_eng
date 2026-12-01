import { useEffect, useRef, useState, type FormEvent } from "react";
import { useBlocker, useLocation, useNavigate, useParams } from "react-router";
import { DraftDetail, Publication, type QuestionType } from "@quiz/shared";
import {
  AnswerOption,
  Button,
  ButtonLink,
  Card,
  ConfirmDialog,
  Icon,
  QuestionNav,
  Select,
  TextInput,
  Textarea,
  type SelectOption,
} from "../../components/ui/index.ts";
import { dateLabel, LoadState } from "../Workspace.tsx";
import { useResource } from "../../lib/useResource.ts";
import { apiFetch, ApiFetchError } from "../../lib/apiFetch.ts";
import { scrollAndFocus } from "../../lib/scrollAndFocus.ts";
import entryStyles from "../EntryPage.module.css";
import styles from "./TeacherPage.module.css";
import {
  addOption,
  addQuestion,
  createDraft,
  describeFields,
  MIN_OPTIONS,
  MIN_QUESTIONS,
  optionHasContent,
  questionHasContent,
  questionHasError,
  removeOption,
  removeQuestion,
  setOptionCorrect,
  setOptionText,
  setPrompt,
  setQuestionType,
  toCreateRequest,
  validateDraft,
  type FieldErrors,
  type OptionDraft,
  type QuestionDraft,
  type QuizDraft,
} from "./quizDraft.ts";

const questionTypes: SelectOption<QuestionType>[] = [
  { value: "SINGLE_CHOICE", label: "Single choice" },
  { value: "MULTIPLE_SELECT", label: "Multiple select" },
];

const questionTargetId = (question: QuestionDraft) =>
  `question-${question.key}`;

type PendingDelete = {
  title: string;
  message: string;
  remove: (draft: QuizDraft) => QuizDraft;
};

type QuestionCardProps = {
  question: QuestionDraft;
  index: number;
  canRemove: boolean;
  errors: FieldErrors;
  onChange: (change: (draft: QuizDraft) => QuizDraft) => void;
  onConfirmDelete: (request: PendingDelete) => void;
};

function QuestionCard({
  question,
  index,
  canRemove,
  errors,
  onChange,
  onConfirmDelete,
}: QuestionCardProps) {
  const number = index + 1;
  // Blank rows hold nothing worth protecting, so they delete straight away.
  function deleteQuestion() {
    const remove = (draft: QuizDraft) => removeQuestion(draft, question.key);
    if (questionHasContent(question))
      onConfirmDelete({
        title: `Delete question ${number}?`,
        message: "Its text and options will be removed. This can’t be undone.",
        remove,
      });
    else onChange(remove);
  }
  function deleteOption(option: OptionDraft, optionNumber: number) {
    const remove = (draft: QuizDraft) =>
      removeOption(draft, question.key, option.key);
    if (optionHasContent(option))
      onConfirmDelete({
        title: `Delete option ${optionNumber}?`,
        message: `It will be removed from question ${number}. This can’t be undone.`,
        remove,
      });
    else onChange(remove);
  }
  const optionsError = errors[`questions.${index}.options`];
  const optionsErrorId = `${question.key}-options-error`;
  return (
    <Card
      id={questionTargetId(question)}
      tabIndex={-1}
      className={`${styles.stack} ${styles.questionCard}`}
    >
      <div className={styles.cardHeading}>
        <h2>
          <span className={styles.visuallyHidden}>Question </span>
          {number}.
        </h2>
        <Button
          className={styles.iconButton}
          variant="secondary"
          disabled={!canRemove}
          aria-label={`Remove question ${number}`}
          onClick={deleteQuestion}
        >
          <Icon name="trash" className={styles.removeIcon} />
        </Button>
      </div>
      <Textarea
        label="Question text"
        rows={2}
        required
        value={question.prompt}
        error={errors[`questions.${index}.prompt`]}
        onChange={(event) => {
          const { value } = event.target;
          onChange((draft) => setPrompt(draft, question.key, value));
        }}
      />
      <fieldset
        className={styles.group}
        aria-describedby={optionsError ? optionsErrorId : undefined}
      >
        <legend>Options</legend>
        <p className={styles.hint}>
          {question.type === "SINGLE_CHOICE"
            ? "Mark the one correct option."
            : "Mark every correct option."}
        </p>
        {question.options.map((option, optionIndex) => {
          const optionNumber = optionIndex + 1;
          return (
            <div key={option.key} className={styles.optionRow}>
              <TextInput
                label={`Option ${optionNumber}`}
                required
                value={option.text}
                error={errors[`questions.${index}.options.${optionIndex}.text`]}
                onChange={(event) => {
                  const { value } = event.target;
                  onChange((draft) =>
                    setOptionText(draft, question.key, option.key, value),
                  );
                }}
              />
              <AnswerOption
                className={styles.correct}
                type={question.type === "SINGLE_CHOICE" ? "radio" : "checkbox"}
                name={`${question.key}-correct`}
                label={
                  <>
                    Correct
                    <span className={styles.visuallyHidden}>
                      {" "}
                      answer: option {optionNumber}
                    </span>
                  </>
                }
                checked={option.isCorrect}
                onChange={(event) => {
                  const { checked } = event.target;
                  onChange((draft) =>
                    setOptionCorrect(draft, question.key, option.key, checked),
                  );
                }}
              />
              <Button
                className={`${styles.iconButton} ${styles.removeOption}`}
                variant="secondary"
                disabled={question.options.length <= MIN_OPTIONS}
                aria-label={`Remove option ${optionNumber} from question ${number}`}
                onClick={() => deleteOption(option, optionNumber)}
              >
                <Icon name="trash" className={styles.removeIcon} />
              </Button>
            </div>
          );
        })}
        {optionsError && (
          <p
            id={optionsErrorId}
            className={styles.error}
            tabIndex={-1}
            data-field-error
          >
            {optionsError}
          </p>
        )}
        <div className={styles.optionActions}>
          <Button
            variant="secondary"
            onClick={() => onChange((draft) => addOption(draft, question.key))}
          >
            <Icon name="plus" /> Add option
          </Button>
          <Select
            aria-label={`Type of question ${number}`}
            value={question.type}
            options={questionTypes}
            onChange={(type) =>
              onChange((draft) => setQuestionType(draft, question.key, type))
            }
          />
        </div>
      </fieldset>
    </Card>
  );
}

function localDeadline(value: string | null) {
  if (!value) return "";
  const t = new Date(value);
  return new Date(t.getTime() - t.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
function hydrate(record: DraftDetail | null): QuizDraft {
  const blank = createDraft();
  if (!record) return blank;
  return {
    title: record.title,
    questions: record.questions.length
      ? record.questions.map((q) => ({
          ...q,
          key: crypto.randomUUID(),
          options: q.options.map((o) => ({ ...o, key: crypto.randomUUID() })),
        }))
      : blank.questions,
  };
}
function Editor({ initial }: { initial: DraftDetail | null }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [record, setRecord] = useState(initial),
    [draft, setDraft] = useState(() => hydrate(initial));
  const [deadline, setDeadline] = useState(() =>
    localDeadline(initial?.deadlineAt ?? null),
  );
  const [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(location.state?.draftSaved && initial?.state === "DRAFT" ? "Draft saved. You can reopen it from your workspace." : "");
  const [error, setError] = useState(""),
    [fields, setFields] = useState<FieldErrors>({});
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(
    null,
  );
  const formRef = useRef<HTMLFormElement>(null);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => {
    if (!initial && record && !dirty && !busy && !error) {
      navigate("/teacher/quizzes/" + record.id, { replace: true, state: { draftSaved: true } });
    }
  }, [initial, record, dirty, busy, error, navigate]);
  function change(update: (v: QuizDraft) => QuizDraft) {
    setDraft(update);
    setDirty(true);
    setFields({});
    setNotice("");
    setError("");
  }
  function invalid(errors: FieldErrors) {
    setFields(errors);
    setError("Review the highlighted fields.");
    requestAnimationFrame(() => {
      const el = formRef.current?.querySelector<HTMLElement>(
        '[aria-invalid="true"],[data-field-error]',
      );
      if (el) scrollAndFocus(el, "center");
    });
  }
  async function save(publish: boolean) {
    if (busy) return;
    setError("");
    setNotice("");
    if (publish) {
      const errors = validateDraft(draft);
      if (!deadline) errors.deadlineAt = "Choose a deadline before publishing.";
      if (Object.keys(errors).length) {
        invalid(errors);
        return;
      }
    }
    setBusy(true);
    try {
      let saved = record;
      if (!saved || dirty) {
        const body = {
          ...toCreateRequest(draft),
          deadlineAt: deadline ? new Date(deadline).toISOString() : null,
          ...(saved ? { revision: saved.revision } : {}),
        };
        saved = DraftDetail.parse(
          await apiFetch(
            saved ? "/api/teacher/quizzes/" + saved.id : "/api/quizzes",
            { method: saved ? "PUT" : "POST", body: JSON.stringify(body) },
          ),
        );
        setRecord(saved);
        setDirty(false);
      }
      if (publish) {
        const publication = Publication.parse(
          await apiFetch("/api/teacher/quizzes/" + saved.id + "/publish", {
            method: "POST",
            body: JSON.stringify({ revision: saved.revision }),
          }),
        );
        setRecord({ ...saved, ...publication });
      } else setNotice("Draft saved. You can reopen it from your workspace.");
    } catch (e) {
      if (e instanceof ApiFetchError && e.error.fields)
        invalid({
          ...describeFields(Object.keys(e.error.fields), draft),
          ...e.error.fields,
        });
      else setError(e instanceof Error ? e.message : "Could not save quiz.");
    } finally {
      setBusy(false);
    }
  }
  if (record && record.state !== "DRAFT") {
    const link = record.shareUrl
      ? new URL(record.shareUrl, window.location.origin).href
      : "";
    return (
      <>
        <header className="pageIntro">
          <small>
            {record.state === "PUBLISHED"
              ? "Published quiz"
              : "Historical quiz"}
          </small>
          <h1>{record.title}</h1>
          <p>{dateLabel(record.deadlineAt)}</p>
        </header>
        <div className="flow">
          {link && (
            <Card>
              <div className="flow">
                <h2>Share with students</h2>
                <p>
                  Quiz code{" "}
                  <strong className="accessCode">{record.accessCode}</strong>
                </p>
                <TextInput
                  readOnly
                  label="Share link"
                  value={link}
                  onFocus={(e) => e.target.select()}
                />
                <Button
                  variant="secondary"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(link);
                      setNotice("Link copied.");
                    } catch {
                      setNotice("Select the share link and copy it.");
                    }
                  }}
                >
                  Copy link
                </Button>
                <p role="status">{notice}</p>
              </div>
            </Card>
          )}
          <div className="actionsRow">
            <ButtonLink to={"/teacher/quizzes/" + record.id + "/results"}>
              View results
            </ButtonLink>
            <ButtonLink variant="secondary" to="/teacher">
              Back to workspace
            </ButtonLink>
          </div>
          {record.questions.map((q, i) => (
            <Card key={i}>
              <h2>
                {i + 1}. {q.prompt}
              </h2>
              <p>
                Answer key:{" "}
                {q.options
                  .filter((o) => o.isCorrect)
                  .map((o) => o.text)
                  .join(", ")}
              </p>
            </Card>
          ))}
        </div>
      </>
    );
  }
  return (
    <>
      <header className={entryStyles.header}>
        <p className={entryStyles.eyebrow}>Teacher workspace</p>
        <h1>{record ? "Edit draft" : "Create a quiz"}</h1>
        <p className={entryStyles.lead}>
          Save your progress at any time. Publishing locks the questions, answer
          key and deadline.
        </p>
      </header>
      <div className={styles.layout}>
        <QuestionNav
          items={draft.questions.map((q, i) => ({
            targetId: questionTargetId(q),
            hasError: questionHasError(fields, i),
          }))}
        />
        <form
          ref={formRef}
          className={styles.form}
          noValidate
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void save(false);
          }}
        >
          <fieldset className="editorFields" disabled={busy}>
            <Card>
              <div className="flow">
                <TextInput
                  label="Quiz title"
                  required
                  value={draft.title}
                  error={fields.title}
                  onChange={(e) =>
                    change((d) => ({ ...d, title: e.target.value }))
                  }
                />
                <TextInput
                  type="datetime-local"
                  label="Deadline"
                  hint={
                    "Time zone: " +
                    Intl.DateTimeFormat().resolvedOptions().timeZone
                  }
                  value={deadline}
                  error={fields.deadlineAt}
                  onChange={(e) => {
                    setDeadline(e.target.value);
                    change((d) => d);
                  }}
                />
              </div>
            </Card>
            {draft.questions.map((q, i) => (
              <QuestionCard
                key={q.key}
                question={q}
                index={i}
                canRemove={draft.questions.length > MIN_QUESTIONS}
                errors={fields}
                onChange={change}
                onConfirmDelete={setPendingDelete}
              />
            ))}
            <div className="actionsRow">
              <Button variant="secondary" onClick={() => change(addQuestion)}>
                Add question
              </Button>
              <Button variant="secondary" type="submit">
                Save draft
              </Button>
              <Button onClick={() => void save(true)}>Publish quiz</Button>
            </div>
          </fieldset>
          {error && (
            <p className="errorLine" role="alert">
              {error}
            </p>
          )}
          <p role="status">{busy ? "Saving…" : notice}</p>
        </form>
      </div>
      <div className="toolbar">
        <ButtonLink to="/teacher" variant="secondary">
          Back to workspace
        </ButtonLink>
      </div>
      <ConfirmDialog
        open={!!pendingDelete}
        title={pendingDelete?.title ?? ""}
        message={pendingDelete?.message ?? ""}
        confirmLabel="Delete"
        cancelLabel="Keep"
        onConfirm={() => {
          if (pendingDelete) change(pendingDelete.remove);
          setPendingDelete(null);
        }}
        onCancel={() => setPendingDelete(null)}
      />
      <ConfirmDialog
        open={blocker.state === "blocked"}
        title="Leave without saving?"
        message="Your latest changes have not been saved."
        confirmLabel="Leave"
        cancelLabel="Keep editing"
        onConfirm={() => blocker.proceed?.()}
        onCancel={() => blocker.reset?.()}
      />
    </>
  );
}
function ExistingEditor({ id }: { id: string }) {
  const { data, error, reload } = useResource(
    "/api/teacher/quizzes/" + encodeURIComponent(id),
    DraftDetail,
  );
  return data ? (
    <Editor key={data.id} initial={data} />
  ) : (
    <LoadState error={error} reload={reload} />
  );
}
export function TeacherPage() {
  const { quizId } = useParams();
  return quizId ? (
    <ExistingEditor key={quizId} id={quizId} />
  ) : (
    <Editor initial={null} />
  );
}
