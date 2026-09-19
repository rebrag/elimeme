import type { ReactNode } from "react";

interface Props {
  title: string;
  /** One line next to the title while the block is closed. */
  summary: string;
  defaultOpen?: boolean;
  onToggle?: (open: boolean) => void;
  children: ReactNode;
}

/** A collapsible card for one part of the bot's configuration. */
export function OpsBlock({ title, summary, defaultOpen = false, onToggle, children }: Props) {
  return (
    <details className="card ops__block" open={defaultOpen} onToggle={(e) => onToggle?.(e.currentTarget.open)}>
      <summary className="ops__summary">
        <span className="ops__title">{title}</span>
        {summary && <span className="ops__hint muted">{summary}</span>}
      </summary>
      <div className="ops__body">{children}</div>
    </details>
  );
}
