import { useEffect, useId, useRef, type ReactNode } from "react";
import { CloseIcon } from "./Icons.js";

interface Props {
  title: string;
  /** A line or two under the title. */
  intro?: ReactNode;
  className?: string;
  /** Must be stable (useCallback): the Escape listener is bound to it. */
  onClose: () => void;
  children: ReactNode;
}

/** A dialog over the page: closes on Escape, the backdrop or its button, and hands focus back to what opened it. */
export function Modal({ title, intro, className, onClose, children }: Props) {
  const id = useId();
  const dialog = useRef<HTMLElement>(null);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      opener?.focus();
    };
  }, [onClose]);

  return (
    <div className="modal" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <section
        ref={dialog}
        tabIndex={-1}
        className={`card modal__dialog${className ? ` ${className}` : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
      >
        <header className="modal__head">
          <div>
            <h2 id={id} className="modal__title">
              {title}
            </h2>
            {intro}
          </div>
          <button className="icon-btn" onClick={onClose} title="Close" aria-label="Close">
            <CloseIcon />
          </button>
        </header>
        <div className="modal__body">{children}</div>
      </section>
    </div>
  );
}
