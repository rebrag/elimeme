import { useId, type ReactNode } from "react";

interface Props {
  title: string;
  /** Status next to the title: a count, a badge, a one-line hint. */
  hint?: ReactNode;
  /** Controls on the right of the header. */
  actions?: ReactNode;
  /** The body is a flex column whose child fills it, for content that has its own scroller (the log). */
  fill?: boolean;
  /** Keep the panel mounted, so its state survives, but take it off the screen. */
  hidden?: boolean;
  className?: string;
  children: ReactNode;
}

/** A card with a fixed header and a body that scrolls on its own, so the page never has to. */
export function Panel({ title, hint, actions, fill = false, hidden = false, className, children }: Props) {
  const id = useId();
  return (
    <section className={`card panel${className ? ` ${className}` : ""}`} aria-labelledby={id} hidden={hidden}>
      <header className="panel__head">
        <h2 id={id} className="panel__title">
          {title}
        </h2>
        {hint && <div className="panel__hint">{hint}</div>}
        {actions && <div className="panel__actions">{actions}</div>}
      </header>
      <div className={`panel__body${fill ? " panel__body--fill" : ""}`}>{children}</div>
    </section>
  );
}
