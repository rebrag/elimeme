import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";

interface Props {
  src: string;
  /** Tried in order when the previous one fails to load. */
  fallbacks?: string[] | undefined;
  ticker: string;
  /** Shown under the enlarged image; falls back to the ticker. */
  name?: string | undefined;
  size?: number | undefined;
}

/**
 * Waits before asking again for a logo that failed, the last one repeating. A coin launched minutes ago has no logo
 * until long.xyz has resized its picture, so a miss is usually temporary.
 */
const RETRY_MS = [15_000, 30_000, 60_000, 120_000, 300_000];

/** `url` made unique to this moment, so the browser does not answer from its memory of an earlier failed load. */
function retryUrl(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}retry=${Date.now()}`;
}

/**
 * Token logo with graceful fallback: the long.xyz image, then any alternates, then a ticker monogram.
 * While the monogram shows, the long.xyz image is probed again in the background with a growing delay and swapped in
 * once it loads, so a fresh coin's card fills in without a page reload.
 * Clicking a loaded logo opens it full size in a lightbox; the monogram has nothing to enlarge and stays inert.
 */
export function TokenImage({ src, fallbacks = [], ticker, name, size = 56 }: Props) {
  const [index, setIndex] = useState(0);
  /** Background probes of `src` that failed so far; sets the wait before the next one. */
  const [retries, setRetries] = useState(0);
  /** The probe URL that loaded, shown in place of `src` (the browser already holds its bytes). */
  const [recovered, setRecovered] = useState<string | null>(null);
  const [lastSrc, setLastSrc] = useState(src);
  const [open, setOpen] = useState(false);
  if (src !== lastSrc) {
    // The token behind this component changed: start the fallback chain over.
    setLastSrc(src);
    setIndex(0);
    setRetries(0);
    setRecovered(null);
    setOpen(false);
  }
  const sources = [recovered ?? src, ...fallbacks.filter((f) => f !== src)];
  const current = sources[index];
  const exhausted = !current;

  useEffect(() => {
    if (!exhausted) return;
    // Probe off screen so the monogram does not flicker to a blank image and back on every miss.
    const probe = new Image();
    probe.onload = () => {
      setRecovered(probe.src);
      setIndex(0);
    };
    probe.onerror = () => setRetries((n) => n + 1);
    const timer = setTimeout(
      () => {
        probe.src = retryUrl(src);
      },
      RETRY_MS[Math.min(retries, RETRY_MS.length - 1)],
    );
    return () => {
      clearTimeout(timer);
      probe.onload = null;
      probe.onerror = null;
    };
  }, [exhausted, retries, src]);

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
