import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";

interface Props {
  /** null when there is no picture at all (a refused idea never had one drawn): straight to the monogram. */
  src: string | null;
  /** Tried in order when the previous one fails to load. */
  fallbacks?: string[] | undefined;
  ticker: string;
  /** Shown under the enlarged image; falls back to the ticker. */
  name?: string | undefined;
  size?: number | undefined;
}

/**
 * Token logo with graceful fallback: the long.xyz image, then any alternates, then a ticker monogram.
 * Clicking a loaded logo opens it full size in a lightbox; the monogram has nothing to enlarge and stays inert.
 */
export function TokenImage({ src, fallbacks = [], ticker, name, size = 56 }: Props) {
  const sources = [src, ...fallbacks.filter((f) => f !== src)].filter((s): s is string => Boolean(s));
  const [index, setIndex] = useState(0);
  const [lastSrc, setLastSrc] = useState(src);
  const [open, setOpen] = useState(false);
  if (src !== lastSrc) {
    // The token behind this component changed: start the fallback chain over.
    setLastSrc(src);
    setIndex(0);
    setOpen(false);
  }
  const current = sources[index];
  const style = { width: size, height: size };
  if (!current) {
    return (
      <div className="token-image token-image--mono" style={style} aria-label={ticker}>
        {ticker.slice(0, 3)}
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        className="token-image-button"
        style={style}
        onClick={() => setOpen(true)}
        title={`View ${ticker} image full size`}
      >
        <img
          className="token-image"
          style={style}
          src={current}
          alt={`${ticker} logo`}
          loading="lazy"
          onError={() => setIndex((i) => i + 1)}
        />
      </button>
      {open && <Lightbox src={current} ticker={ticker} name={name} onClose={() => setOpen(false)} />}
    </>
  );
}

interface LightboxProps {
  src: string;
  ticker: string;
  name: string | undefined;
  onClose: () => void;
}

/**
 * Modal enlargement of one token image. Built on the native dialog so the browser handles focus trapping and
 * stacking. Escape is handled explicitly rather than through the dialog's cancel path, which some embedded
 * browsers do not fire; clicking the backdrop (the dialog itself, outside its content) closes it too.
 */
function Lightbox({ src, ticker, name, onClose }: LightboxProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
  }, []);

  const onBackdropClick = (e: MouseEvent<HTMLDialogElement>) => {
    if (e.target === e.currentTarget) onClose();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <dialog
      ref={ref}
      className="lightbox"
      aria-label={`${ticker} image`}
      onClose={onClose}
      onClick={onBackdropClick}
      onKeyDown={onKeyDown}
    >
      <figure className="lightbox__figure">
        <img className="lightbox__image" src={src} alt={`${ticker} logo, enlarged`} />
        <figcaption className="lightbox__caption">
          <span className="lightbox__ticker">${ticker}</span>
          {name && name !== ticker && <span className="lightbox__name">{name}</span>}
        </figcaption>
      </figure>
      <button type="button" className="lightbox__close" onClick={onClose} aria-label="Close">
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        >
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </dialog>
  );
}
