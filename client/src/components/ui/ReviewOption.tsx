import { Icon } from "./Icon.tsx";
import styles from "./ReviewOption.module.css";

export type ReviewOptionProps = {
  type: "radio" | "checkbox";
  label: string;
  selected: boolean;
  // null when the answer key is unavailable, for example on a historical quiz.
  correct: boolean | null;
};

// Read-only counterpart of AnswerOption for result pages. A checked indicator shows what was chosen;
// the border and mark show correctness, so green never means "selected".
export function ReviewOption({ type, label, selected, correct }: ReviewOptionProps) {
  const missed = correct === true && !selected;
  const wrong = correct === false && selected;
  const state = correct === true ? styles.correct : wrong ? styles.wrong : "";
  const description = [
    selected ? "Your choice" : null,
    correct === true ? "correct answer" : wrong ? "not correct" : null,
    missed ? "missed" : null,
  ].filter(Boolean).join(", ");
  return <li className={`${styles.option} ${state}`}>
    <span className={`${styles.indicator} ${type === "radio" ? styles.radio : ""} ${selected ? styles.selected : ""}`} aria-hidden="true"><Icon name="check" /></span>
    <span className={styles.label}>{label}</span>
    {description && <span className={styles.visuallyHidden}>({description})</span>}
    {correct === true && <span className={`${styles.mark} ${styles.markCorrect}`} aria-hidden="true">{missed && "Missed"}<Icon name="check" /></span>}
    {wrong && <span className={`${styles.mark} ${styles.markWrong}`} aria-hidden="true"><Icon name="error" /></span>}
  </li>;
}
