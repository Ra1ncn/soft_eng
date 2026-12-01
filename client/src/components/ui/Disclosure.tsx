import { useId, useState, type ReactNode } from "react";
import { Icon } from "./Icon.tsx";
import styles from "./Disclosure.module.css";

export type DisclosureProps = {
  summary: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
};

// A toggle row whose content folds away with a height animation. Closed content stays in the page,
// so reopening is instant, but `inert` keeps it out of keyboard focus and the accessibility tree.
export function Disclosure({ summary, defaultOpen = true, className = "", children }: DisclosureProps) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  return <div className={className}>
    <button type="button" className={styles.toggle} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((value) => !value)}>
      <Icon name="chevron" className={styles.chevron} />{summary}
    </button>
    <div id={panelId} className={`${styles.panel} ${open ? styles.open : ""}`} inert={!open}>
      <div className={styles.clip}><div className={styles.content}>{children}</div></div>
    </div>
  </div>;
}
