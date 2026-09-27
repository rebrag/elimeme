import { useState, type ReactNode } from "react";
import type {
  FeedAuthor,
  FeedParent,
  FeedPlatform,
  NestedTweetView,
  TweetContent,
  TweetKind,
  TweetStats,
} from "../../../src/dashboard/types.js";
import { PLATFORM_NAMES } from "../../../src/feed/platforms.js";
import { useNow } from "../hooks/useNow.js";
import { useTweetDetail } from "../hooks/useTweetDetail.js";
import { formatCount, formatDate, formatMonthYear, timeAgo } from "../lib/format.js";
import { ExternalIcon, EyeIcon, HeartIcon, PlayIcon, ReplyIcon, RepostIcon, VerifiedIcon } from "./Icons.js";
import { PlatformIcon } from "./PlatformIcon.js";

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

/**
 * Up to four pictures; one that fails to load (expired media, a blocked host) is left out rather than shown broken.
 * A post with a video shows a play badge over its pictures, or a bare badge when it has none.
 */
function MediaGrid({ urls, video = false }: { urls: string[]; video?: boolean }) {
  const [failed, setFailed] = useState<readonly string[]>([]);
  const media = urls.filter((src) => !failed.includes(src)).slice(0, 4);
  if (media.length === 0) {
    return video ? (
      <div className="tweet-card__video" title="Video">
        <PlayIcon /> video
      </div>
    ) : null;
  }
  return (
    <div className={`tweet-card__media tweet-card__media--${media.length}${video ? " tweet-card__media--video" : ""}`}>
      {media.map((src) => (
        <img
          key={src}
          src={src}
          alt=""
          loading="lazy"
          onError={() => setFailed((f) => (f.includes(src) ? f : [...f, src]))}
        />
      ))}
      {video && (
        <span className="tweet-card__play" aria-label="Video" role="img">
          <PlayIcon />
        </span>
      )}
    </div>
  );
}

/**
 * Replies, reposts, likes and views; a count the source never gave is left out, and a row with nothing to say is
 * not shown.
 */
function StatsRow({ stats, className }: { stats: TweetStats | null | undefined; className?: string }) {
  if (!stats) return null;
  const items: { icon: ReactNode; value: number; title: string }[] = [];
  if (stats.replies !== null) items.push({ icon: <ReplyIcon />, value: stats.replies, title: "Replies" });
  if (stats.retweets !== null) items.push({ icon: <RepostIcon />, value: stats.retweets, title: "Reposts" });
  if (stats.likes !== null) items.push({ icon: <HeartIcon />, value: stats.likes, title: "Likes" });
  if (stats.views !== null) items.push({ icon: <EyeIcon />, value: stats.views, title: "Views" });
  if (items.length === 0) return null;
  return (
    <ul className={`tweet-card__stats${className ? ` ${className}` : ""}`} aria-label="Engagement">
      {items.map((i) => (
        <li key={i.title} title={i.title}>
          {i.icon}
          <span className="mono">{formatCount(i.value)}</span>
        </li>
      ))}
    </ul>
  );
}

/** The name with the blue check when the account has one. */
function Author({ name, verified }: { name: string; verified: boolean }) {
  return (
    <>
      <span className="tweet-card__author">{name}</span>
      {verified && <VerifiedIcon className="tweet-card__verified" aria-label="Verified" role="img" />}
    </>
  );
}

/** The post a reply answers or a quote wraps, nested in the card the way X shows it. */
type ParentContent = FeedParent | NestedTweetView;

function ParentCard({ parent, now }: { parent: ParentContent; now: number }) {
  const stats = "stats" in parent ? parent.stats : null;
  return (
    <article className="tweet-card__parent">
      <header className="tweet-card__parent-head">
        <TweetAvatar tweet={parent} size="sm" />
        <span className="tweet-card__parent-who">
          <Author name={parent.authorName} verified={parent.verified} />
          <span className="tweet-card__handle">
            @{parent.authorHandle}
            {parent.createdAt ? ` · ${timeAgo(parent.createdAt, now)}` : ""}
          </span>
        </span>
      </header>
      {parent.text ? (
        <p className="tweet-card__parent-text">{parent.text}</p>
      ) : (
        parent.mediaUrls.length === 0 && (
          <p className="tweet-card__parent-text tweet-card__text--muted">(text not fetched)</p>
        )
      )}
      <MediaGrid urls={parent.mediaUrls} />
      <StatsRow stats={stats} className="tweet-card__stats--sm" />
    </article>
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
  /** Which platform the post is from; X when absent. The open link and its icon follow it. */
  platform?: FeedPlatform | undefined;
  /** Video files the post carries, for the play badge. */
  videoUrls?: readonly string[] | undefined;
  /** When j7tracker said the post was removed. */
  deletedAt?: string | null | undefined;
  /** The post a reply answers or a quote wraps, as far as the source knew it. */
  parent?: ParentContent | null | undefined;
  /** For a retweet: who wrote the post, while `tweet` names the account that reposted it. */
  originalAuthor?: FeedAuthor | null | undefined;
  /** How j7tracker labels the account, shown where X would show the bio. */
  label?: string | null | undefined;
  /** The author's followers and join date as the feed reported them; the fetched profile fills in the rest. */
  followers?: number | null | undefined;
  joinedAt?: string | null | undefined;
  stats?: TweetStats | null | undefined;
  /**
   * When set, the post is fetched in full from the dashboard on open (X's counts, the blue check, the quoted or
   * answered post with its pictures) and laid over what the feed knew.
   */
  detailId?: string | null | undefined;
  /** Extra content under the tweet, such as what the bot made of it. */
  children?: ReactNode;
}

function contextLine(kind: TweetKind | undefined, handle: string | undefined): string | null {
  switch (kind) {
    case "reply":
      return handle ? `Replying to @${handle}` : "Reply";
    case "quote":
      return handle ? `Quoting @${handle}` : "Quote post";
    case "retweet":
      return handle ? `Reposted by @${handle}` : "Repost";
    case "external":
      return "Not an X post";
    default:
      return null;
  }
}

/**
 * A tweet as a card: author with picture and blue check, the account's label, what it answers or quotes (as a
 * nested post with its own pictures and counts), the text, up to four pictures, its counts, and the link.
 * Used inside the hover preview on token cards and feed rows; it does not position itself.
 */
export function TweetPreview({
  tweet,
  url,
  postedAt,
  kind,
  platform = "x",
  videoUrls,
  deletedAt,
  parent,
  originalAuthor,
  label,
  followers,
  joinedAt,
  stats,
  detailId,
  children,
}: TweetPreviewProps) {
  const now = useNow();
  const detail = useTweetDetail(detailId ?? null).tweet;
  // What the feed delivered is shown at once; X's fuller record takes over field by field as it arrives.
  const content = tweet ?? detail;
  const shortUrl = url.replace(/^https?:\/\/(www\.)?/, "");
  const platformName = PLATFORM_NAMES[platform];
  const shownKind = kind ?? detail?.kind;
  const shownParent = detail?.parent ?? parent ?? null;
  const parentHandle = shownParent?.authorHandle ?? detail?.replyTo?.handle;
  // A retweet's feed record names the account that reposted; the card is about the post, so it names its writer.
  const repost = shownKind === "retweet" && content ? content : null;
  // A post from a known platform needs no "not an X post" line: the header's mark and the footer's link say so.
  const context =
    shownKind === "external" && platform !== "other"
      ? null
      : contextLine(shownKind, repost ? repost.authorHandle : parentHandle);
  // The feed stamps a repost with the moment of the repost; the card is about the post, so X's date wins there.
  const posted = (repost ? detail?.createdAt : null) ?? postedAt ?? detail?.createdAt ?? null;
  const shownStats = detail?.stats ?? stats ?? null;
  const author: Pick<TweetContent, "authorName" | "authorHandle" | "avatarUrl" | "verified"> | null = repost
    ? detail
      ? { ...detail }
      : originalAuthor
        ? {
            authorName: originalAuthor.name,
            authorHandle: originalAuthor.handle,
            avatarUrl: originalAuthor.avatarUrl,
            verified: originalAuthor.verified,
          }
        : content
    : content && { ...content, verified: detail?.verified ?? content.verified };
  // The feed's follower count came with the tweet, so it is the fresher one; the lookup adds the join date. For a
  // repost the feed's numbers are the reposter's, so only the looked-up profile of the writer counts.
  const shownFollowers = (repost ? null : followers) ?? detail?.profile?.followers ?? null;
  const shownJoined = (repost ? null : joinedAt) ?? detail?.profile?.joinedAt ?? null;
  return (
    <article className="tweet-card">
      {content && author ? (
        <>
          <header className="tweet-card__head">
            <TweetAvatar tweet={author} />
            <span className="tweet-card__who">
              <span className="tweet-card__name">
                <Author name={author.authorName} verified={author.verified} />
              </span>
              <span className="tweet-card__handle">
                @{author.authorHandle}
                {posted ? ` · ${timeAgo(posted, now)}` : ""}
              </span>
            </span>
            <a
              className="tweet-card__open"
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              title={`Open on ${platformName}`}
              aria-label={`Open on ${platformName}`}
            >
              <PlatformIcon platform={platform} className="tweet-card__x" aria-hidden="true" role={undefined} />
              <ExternalIcon />
            </a>
          </header>
          {deletedAt && (
            <p className="tweet-card__deleted" title={formatDate(deletedAt)}>
              Deleted by the author {timeAgo(deletedAt, now)}
            </p>
          )}
          {(shownJoined || shownFollowers !== null) && (
            <p className="tweet-card__profile">
              {shownJoined && (
                <span title={formatDate(shownJoined)}>
                  Joined <b>{formatMonthYear(shownJoined)}</b>
                </span>
              )}
              {shownJoined && shownFollowers !== null && " · "}
              {shownFollowers !== null && (
                <span title={`${shownFollowers.toLocaleString()} followers`}>
                  <b>{formatCount(shownFollowers)}</b> Followers
                </span>
              )}
            </p>
          )}
          {label && <p className="tweet-card__label">{label}</p>}
          {context && <p className="tweet-card__context">{context}</p>}
          <p className="tweet-card__text">
            {content.text || <span className="tweet-card__text--muted">(no text)</span>}
          </p>
          <MediaGrid urls={content.mediaUrls} video={(videoUrls?.length ?? 0) > 0} />
          {shownParent && <ParentCard parent={shownParent} now={now} />}
          {(posted || shownStats) && (
            <div className="tweet-card__meta">
              {posted && (
                <time className="tweet-card__time" dateTime={posted}>
                  {formatDate(posted)}
                </time>
              )}
              <StatsRow stats={shownStats} />
            </div>
          )}
        </>
      ) : (
        <p className="tweet-card__text tweet-card__text--muted">
          {platform === "x"
            ? "Tweet text is not available (deleted, protected, or not fetched yet)."
            : `The ${platformName} post's text is not available.`}
        </p>
      )}
      {children}
      <footer className="tweet-card__foot">
        <span className="tweet-card__url">{shortUrl}</span>
      </footer>
    </article>
  );
}
