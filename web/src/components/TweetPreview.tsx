import { useState, type ReactNode } from "react";
import type { FeedTweet, TweetContent, TweetKind } from "../../../src/dashboard/types.js";
import { useNow } from "../hooks/useNow.js";
import { formatDate, timeAgo } from "../lib/format.js";
import { XIcon } from "./Icons.js";

/** Short label for a tweet's kind; empty for an original post, which needs none. */
export const KIND_COPY: Record<TweetKind, string> = {
  original: "",
  reply: "reply",
  retweet: "retweet",
  quote: "quote",
  external: "external",
};

interface AvatarProps {
  tweet: Pick<TweetContent, "avatarUrl" | "authorName" | "authorHandle">;
  size?: "sm" | "md";
}

/** The author's profile picture, or their initial when the source had none or the picture fails to load. */
export function TweetAvatar({ tweet, size = "md" }: AvatarProps) {
  const [broken, setBroken] = useState(false);
  const initial = (tweet.authorName || tweet.authorHandle).trim().charAt(0).toUpperCase() || "?";
  return (
    <span className={`avatar avatar--${size}`} aria-hidden="true">
      {tweet.avatarUrl && !broken ? (
        <img src={tweet.avatarUrl} alt="" loading="lazy" onError={() => setBroken(true)} />
      ) : (
        initial
      )}
    </span>
  );
}

export interface TweetPreviewProps {
  /** The tweet's content, or null when X would not serve it (deleted, protected, not fetched yet). */
  tweet: TweetContent | null;
  /** The tweet's link, shown in the footer; the only thing known when the content is unavailable. */
  url: string;
  /** When it was posted: shown as a ticking age next to the handle and as the full date in the footer. */
  postedAt?: string | null | undefined;
  kind?: TweetKind | undefined;
  /** The post a reply answers or a quote wraps; its text is shown as a quote block when known. */
  parent?: FeedTweet["parent"] | undefined;
  /** Extra content under the tweet, such as what the bot made of it. */
  children?: ReactNode;
}

function contextLine(kind: TweetKind | undefined, parent: FeedTweet["parent"] | undefined): string | null {
  switch (kind) {
    case "reply":
      return parent ? `Replying to @${parent.authorHandle}` : "Reply";
    case "quote":
      return parent ? `Quoting @${parent.authorHandle}` : "Quote post";
    case "retweet":
      return "Repost";
    case "external":
      return "Not an X post";
    default:
      return null;
  }
}

/**
 * A tweet as a card: author with picture, what it answers or quotes, the text, up to four pictures, and the link.
 * Used inside the hover preview on token cards and feed rows; it does not position itself.
 */
export function TweetPreview({ tweet, url, postedAt, kind, parent, children }: TweetPreviewProps) {
  const now = useNow();
  /** Pictures that failed to load (expired media, a blocked host) are left out rather than shown broken. */
  const [failed, setFailed] = useState<readonly string[]>([]);
  const shortUrl = url.replace(/^https?:\/\/(www\.)?/, "");
  const context = contextLine(kind, parent);
  const media = tweet ? tweet.mediaUrls.filter((src) => !failed.includes(src)).slice(0, 4) : [];
  return (
    <article className="tweet-card">
      {tweet ? (
        <>
          <header className="tweet-card__head">
            <TweetAvatar tweet={tweet} />
            <span className="tweet-card__who">
              <span className="tweet-card__author">{tweet.authorName}</span>
              <span className="tweet-card__handle">
                @{tweet.authorHandle}
                {postedAt ? ` · ${timeAgo(postedAt, now)}` : ""}
              </span>
            </span>
            <XIcon className="tweet-card__x" />
          </header>
          {context && <p className="tweet-card__context">{context}</p>}
          <p className="tweet-card__text">{tweet.text || <span className="tweet-card__text--muted">(no text)</span>}</p>
          {media.length > 0 && (
            <div className={`tweet-card__media tweet-card__media--${media.length}`}>
              {media.map((src) => (
                <img
                  key={src}
                  src={src}
                  alt=""
                  loading="lazy"
                  onError={() => setFailed((f) => (f.includes(src) ? f : [...f, src]))}
                />
              ))}
            </div>
          )}
          {parent?.text && (
            <blockquote className="tweet-card__quote">
              <span className="tweet-card__quote-who">
                {parent.authorName} <span className="tweet-card__handle">@{parent.authorHandle}</span>
              </span>
              <span className="tweet-card__quote-text">{parent.text}</span>
            </blockquote>
          )}
        </>
      ) : (
        <p className="tweet-card__text tweet-card__text--muted">
          Tweet text is not available (deleted, protected, or not fetched yet).
        </p>
      )}
      {children}
      <footer className="tweet-card__foot">
        <span className="tweet-card__url">{shortUrl}</span>
        {postedAt && (
          <time className="tweet-card__time" dateTime={postedAt}>
            {formatDate(postedAt)}
          </time>
        )}
      </footer>
    </article>
  );
}
