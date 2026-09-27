import type { FeedOutcome, FeedTweet } from "../../../src/dashboard/types.js";
import { formatDate, formatDuration, timeAgo } from "../lib/format.js";
import { ImageIcon, LaunchIcon } from "./Icons.js";
import { KIND_COPY, TweetAvatar } from "./TweetPreview.js";
import { TweetTooltip } from "./TweetTooltip.js";

/** Row label per outcome; unmatched tweets get none, they are the bulk of the feed. */
const OUTCOME_COPY: Record<FeedOutcome, string> = {
  unmatched: "",
  paused: "paused",
  skipped: "skipped",
  launching: "launching",
  launched: "launched",
  failed: "failed",
};

interface Props {
  /** Newest first, as the bot reports them. */
  tweets: FeedTweet[];
  /** The ticking clock for the ages. */
  now: number;
  /** Opens the manual deploy form for a tweet. */
  onDeploy: (tweet: FeedTweet) => void;
}

/** The tweets the bot picked up from the feed, newest first, each with a hover preview and what became of it. */
export function FeedList({ tweets, now, onDeploy }: Props) {
  if (tweets.length === 0) {
    return <p className="feed__empty muted">No tweets yet. Posts appear here as the feed delivers them.</p>;
  }
  return (
    <ol className="feed" aria-label="Recent tweets from the feed">
      {tweets.map((t) => (
        <FeedRow key={t.id} tweet={t} now={now} onDeploy={onDeploy} />
      ))}
    </ol>
  );
}

/** "received 3s after posting", or the receipt time when the feed's timestamps do not line up. */
function receipt(t: FeedTweet): string {
  const ms = Date.parse(t.receivedAt) - Date.parse(t.createdAt);
  return Number.isFinite(ms) && ms >= 0
    ? `received ${formatDuration(ms)} after posting`
    : `received ${formatDate(t.receivedAt)}`;
}

/** What the bot did with the tweet, for the preview: outcome, rule, and the reason or result. */
function Verdict({ tweet: t }: { tweet: FeedTweet }) {
  const parts = [OUTCOME_COPY[t.outcome] || "no rule matched", t.rule ? `rule ${t.rule}` : null, t.detail].filter(
    (p): p is string => p !== null && p !== "",
  );
  return (
    <p className={`tweet-card__verdict tweet-card__verdict--${t.outcome}`}>
      <span>{parts.join(" · ")}</span>
      <span className="tweet-card__receipt">{receipt(t)}</span>
    </p>
  );
}

function FeedRow({ tweet: t, now, onDeploy }: { tweet: FeedTweet; now: number; onDeploy: (tweet: FeedTweet) => void }) {
  const outcome = OUTCOME_COPY[t.outcome];
  return (
    <li className={`feed__row feed__row--${t.outcome}`}>
      <TweetTooltip
        tweet={t}
        url={t.url}
        postedAt={t.createdAt}
        kind={t.kind}
        parent={t.parent}
        originalAuthor={t.originalAuthor}
        label={t.label}
        followers={t.followers}
        joinedAt={t.joinedAt}
        detailId={t.kind === "external" ? null : t.id}
        extra={<Verdict tweet={t} />}
      >
        {(trigger) => (
          <a className="feed__link" href={t.url} target="_blank" rel="noopener noreferrer" {...trigger}>
            <TweetAvatar tweet={t} size="sm" />
            <span className="feed__who">
              <span className="feed__author">{t.authorName}</span>{" "}
              <span className="feed__handle">@{t.authorHandle}</span>
            </span>
            {t.kind !== "original" && <span className="feed__kind">{KIND_COPY[t.kind]}</span>}
            {/* On narrow screens the row wraps here: author and age above, text and outcome below. */}
            <span className="feed__break" aria-hidden="true" />
            <span className="feed__text">{t.text || "(no text)"}</span>
            {t.mediaUrls.length > 0 && <ImageIcon className="feed__media" />}
            {outcome && (
              <span className={`badge feed__outcome feed__outcome--${t.outcome}`}>
                {t.outcome === "launching" && <span className="spinner" aria-hidden="true" />}
                {outcome}
                {t.rule ? ` · ${t.rule}` : ""}
              </span>
            )}
            <time className="feed__age" dateTime={t.createdAt}>
              {timeAgo(t.createdAt, now)}
            </time>
          </a>
        )}
      </TweetTooltip>
      {/* A button cannot sit inside the link, so it is the row's second child. */}
      {t.kind !== "external" && (
        <button
          type="button"
          className="icon-btn feed__deploy"
          title={`Deploy a coin from @${t.authorHandle}'s post`}
          aria-label={`Deploy a coin from @${t.authorHandle}'s post`}
          onClick={() => onDeploy(t)}
        >
          <LaunchIcon />
        </button>
      )}
    </li>
  );
}
