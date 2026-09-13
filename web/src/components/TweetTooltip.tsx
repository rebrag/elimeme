import { useEffect, useId, useState, type ReactNode } from "react";
import type { TweetView } from "../../../src/dashboard/types.js";
import { XIcon } from "./Icons.js";

export interface TooltipTriggerProps {
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onFocus: () => void;
  onBlur: () => void;
  "aria-describedby": string | undefined;
}

interface Props {
  tweet: TweetView | null;
  url: string;
  /** Renders the trigger element with the hover and focus handlers and the aria-describedby link. */
  children: (trigger: TooltipTriggerProps) => ReactNode;
}

/**
 * Hover or focus the trigger to see the tweet that launched the coin: author, text, and its first picture.
 * The short reveal delay lives in CSS so a cursor sweeping across the chips does not flash previews.
 */
export function TweetTooltip({ tweet, url, children }: Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const show = () => setOpen(true);
  const hide = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <span className="tooltip-anchor" onMouseEnter={show} onMouseLeave={hide}>
      {children({
        onMouseEnter: show,
        onMouseLeave: hide,
        onFocus: show,
        onBlur: hide,
        "aria-describedby": open ? id : undefined,
      })}
      {open && (
        <div className="tweet-tip" role="tooltip" id={id}>
          {tweet ? (
            <>
              <div className="tweet-tip__head">
                <XIcon />
                <span className="tweet-tip__author">{tweet.authorName}</span>
                <span className="tweet-tip__handle">@{tweet.authorHandle}</span>
              </div>
              <p className="tweet-tip__text">{tweet.text || "(no text)"}</p>
              {tweet.mediaUrls[0] && (
                <img className="tweet-tip__image" src={tweet.mediaUrls[0]} alt="" loading="lazy" />
              )}
            </>
          ) : (
            <p className="tweet-tip__text tweet-tip__text--muted">
              Tweet text is not available (deleted, protected, or not fetched yet).
            </p>
          )}
          <span className="tweet-tip__url">{url.replace(/^https?:\/\/(www\.)?/, "")}</span>
        </div>
      )}
    </span>
  );
}
