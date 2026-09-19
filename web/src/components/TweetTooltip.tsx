import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { TweetPreview, type TweetPreviewProps } from "./TweetPreview.js";

export interface TooltipTriggerProps {
  onMouseEnter: (event: { currentTarget: Element }) => void;
  onMouseLeave: () => void;
  onFocus: (event: { currentTarget: Element }) => void;
  onBlur: () => void;
  "aria-describedby": string | undefined;
}

interface Props extends Omit<TweetPreviewProps, "children"> {
  /** Extra content under the tweet in the preview, such as what the bot made of it. */
  extra?: ReactNode;
  /** Renders the trigger element with the hover and focus handlers and the aria-describedby link. */
  children: (trigger: TooltipTriggerProps) => ReactNode;
}

/** Where the trigger sat when the preview opened, in viewport coordinates. */
interface Anchor {
  top: number;
  bottom: number;
  left: number;
}

const GAP = 8;
const MARGIN = 8;
/** Grace period for the cursor to travel from the trigger onto the preview. */
const CLOSE_DELAY_MS = 150;

/**
 * Hover or focus the trigger to see the tweet as a card. The card is rendered at the document root and positioned
 * against the viewport, so it escapes scroll boxes and clipped containers; it opens above the trigger when there
 * is room, else below, and closes on Escape, scroll, or resize. The short reveal delay lives in CSS so a cursor
 * sweeping across a list does not flash previews.
 */
export function TweetTooltip({ children, extra, ...preview }: Props) {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  /** The cursor left the trigger or the card; the preview closes unless it comes back within the grace period. */
  const [leaving, setLeaving] = useState(false);
  const id = useId();
  const open = anchor !== null;

  const show = (event: { currentTarget: Element }) => {
    setLeaving(false);
    const rect = event.currentTarget.getBoundingClientRect();
    setAnchor({ top: rect.top, bottom: rect.bottom, left: rect.left });
  };
  const stay = () => setLeaving(false);
  const hide = () => setLeaving(true);

  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => {
      setAnchor(null);
      setLeaving(false);
    }, CLOSE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  useEffect(() => {
    if (!open) return;
    const close = () => setAnchor(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  /** Places the card once it is in the DOM and its size is known; it stays hidden until then. */
  const place = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el || !anchor) return;
      const size = el.getBoundingClientRect();
      const fitsAbove = anchor.top - GAP - size.height >= MARGIN;
      const fitsBelow = anchor.bottom + GAP + size.height <= window.innerHeight - MARGIN;
      const above = fitsAbove || (!fitsBelow && anchor.top > window.innerHeight - anchor.bottom);
      const top = above ? anchor.top - GAP - size.height : anchor.bottom + GAP;
      const left = Math.min(anchor.left, window.innerWidth - size.width - MARGIN);
      el.style.top = `${Math.max(MARGIN, top)}px`;
      el.style.left = `${Math.max(MARGIN, left)}px`;
      el.dataset["place"] = above ? "above" : "below";
    },
    [anchor],
  );

  return (
    <>
      {children({
        onMouseEnter: show,
        onMouseLeave: hide,
        onFocus: show,
        onBlur: hide,
        "aria-describedby": open ? id : undefined,
      })}
      {open &&
        createPortal(
          <div className="tweet-tip" role="tooltip" id={id} ref={place} onMouseEnter={stay} onMouseLeave={hide}>
            <TweetPreview {...preview}>{extra}</TweetPreview>
          </div>,
          document.body,
        )}
    </>
  );
}
