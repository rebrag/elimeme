import { useCallback, useRef, useState, type ReactNode } from "react";
import type { FeedItem, FeedNotice, FeedOutcome, FeedPost, FeedTweet } from "../../../src/dashboard/types.js";
import { PLATFORM_NAMES } from "../../../src/feed/platforms.js";
import { useDismiss } from "../hooks/useDismiss.js";
import {
  handleOf,
  highlightFor,
  keywordsIn,
  matchKeyword,
  pinnedUntil,
  type FeedPrefs,
  type KeywordPref,
} from "../lib/feed-prefs.js";
import { formatDate, formatDuration, timeAgo } from "../lib/format.js";
import { HoverCard } from "./HoverCard.js";
import {
  BellIcon,
  BellOffIcon,
  EditIcon,
  EyeOffIcon,
  ImageIcon,
  LaunchIcon,
  MoreIcon,
  PinIcon,
  PlayIcon,
  TrashIcon,
  UserMinusIcon,
  UserPlusIcon,
} from "./Icons.js";
import { NoticeCard } from "./NoticeCard.js";
import { PlatformPill } from "./PlatformIcon.js";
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

/** What the bot made of a post, from its registry record. */
export type Verdict = Pick<FeedTweet, "rule" | "outcome" | "detail">;
const UNMATCHED: Verdict = { rule: null, outcome: "unmatched", detail: null };

/** What the row menu can do to the row's account. */
export type AccountAction = "pin" | "unpin" | "alert" | "mute" | "hide";

interface Props {
  /** In the order to show, filtered already. */
  items: FeedItem[];
  /** The ticking clock for the ages, and for the pin countdown. */
  now: number;
  prefs: FeedPrefs;
  /** The bot's verdicts by post id; a post without one is unmatched. */
  outcomes: ReadonlyMap<string, Verdict>;
  /** Rows in the pinned strip count down instead of showing an age. */
  pinned?: boolean;
  /** Opens the manual deploy form for a post. */
  onDeploy: (tweet: FeedTweet) => void;
  onAccount: (action: AccountAction, handle: string) => void;
}

/** The feed's rows, newest first: posts from every platform with what the bot made of each, and the notices. */
export function FeedList({ items, now, prefs, outcomes, pinned = false, onDeploy, onAccount }: Props) {
  return (
    <ol className={`feed${pinned ? " feed--pinned" : ""}`} aria-label={pinned ? "Pinned posts" : "Feed"}>
      {items.map((item) =>
        item.type === "post" ? (
          <PostRow
            key={item.id}
            post={item}
            verdict={outcomes.get(item.id) ?? UNMATCHED}
            now={now}
            prefs={prefs}
            pinned={pinned}
            onDeploy={onDeploy}
            onAccount={onAccount}
          />
        ) : (
          <NoticeRow key={item.id} notice={item} now={now} prefs={prefs} pinned={pinned} onAccount={onAccount} />
        ),
      )}
    </ol>
  );
}

/** "received 3s after posting", "history" for the backlog, or the receipt time when the stamps do not line up. */
function receipt(post: FeedPost): string {
  if (post.backlog) return "delivered as history";
  const ms = Date.parse(post.receivedAt) - Date.parse(post.createdAt);
  return Number.isFinite(ms) && ms >= 0
    ? `received ${formatDuration(ms)} after posting`
    : `received ${formatDate(post.receivedAt)}`;
}

/** What the bot did with the post, for the preview: outcome, rule, and the reason or result. */
function VerdictLine({ post, verdict }: { post: FeedPost; verdict: Verdict }) {
  const parts = [
    OUTCOME_COPY[verdict.outcome] || (post.platform === "x" ? "no rule matched" : "rules never fire on this platform"),
    verdict.rule ? `rule ${verdict.rule}` : null,
    verdict.detail,
  ].filter((p): p is string => p !== null && p !== "");
  return (
    <p className={`tweet-card__verdict tweet-card__verdict--${verdict.outcome}`}>
      <span>{parts.join(" · ")}</span>
      <span className="tweet-card__receipt">{receipt(post)}</span>
    </p>
  );
}

/** The text with every matching keyword marked. */
export function Highlighted({ text, keywords }: { text: string; keywords: readonly KeywordPref[] }) {
  if (keywords.length === 0 || !text) return <>{text}</>;
  const parts: ReactNode[] = [];
  const words = keywords.map((k) => k.word);
  const pattern = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "giu");
  let key = 0;
  for (const piece of text.split(pattern)) {
    if (!piece) continue;
    const keyword = keywords.find((k) => k.word.toLowerCase() === piece.toLowerCase());
    parts.push(
      keyword && matchKeyword(text, keyword) ? <mark key={key++}>{piece}</mark> : <span key={key++}>{piece}</span>,
    );
  }
  return <>{parts}</>;
}

/** The age, or how long a pinned row has left at the top. */
function Age({ item, now, prefs, pinned }: { item: FeedItem; now: number; prefs: FeedPrefs; pinned: boolean }) {
  const at = item.type === "post" ? item.createdAt : item.at;
  const until = pinned ? pinnedUntil(item, prefs) : null;
  if (until !== null) {
    const left = Math.max(0, Math.ceil((until - now) / 1000));
    return (
      <span className="feed__age feed__age--pinned" title={`Pinned for ${prefs.pinSeconds}s; posted ${formatDate(at)}`}>
        <PinIcon /> {left}s
      </span>
    );
  }
  return (
    <time className="feed__age" dateTime={at}>
      {timeAgo(at, now)}
    </time>
  );
}

/** Pin, alert, mute or hide the row's account, from a small menu so the row stays clean. */
function RowMenu({ handle, prefs, onAccount }: { handle: string; prefs: FeedPrefs; onAccount: Props["onAccount"] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);
  const account = prefs.accounts[handle];
  const act = (action: AccountAction) => {
    onAccount(action, handle);
    setOpen(false);
  };
  return (
    <div className="feed__menu" ref={ref}>
      <button
        type="button"
        className="icon-btn feed__more"
        title={`@${handle}: pin, alert, hide`}
        aria-label={`Actions for @${handle}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <MoreIcon />
      </button>
      {open && (
        <div className="menu" role="menu">
          <button type="button" role="menuitem" onClick={() => act(account?.pin ? "unpin" : "pin")}>
            <PinIcon /> {account?.pin ? `Unpin @${handle}` : `Pin @${handle} for ${prefs.pinSeconds}s`}
          </button>
          {account && account.sound !== "none" ? (
            <button type="button" role="menuitem" onClick={() => act("mute")}>
              <BellOffIcon /> Mute @{handle}
            </button>
          ) : (
            <button type="button" role="menuitem" onClick={() => act("alert")}>
              <BellIcon /> Alert on @{handle}
            </button>
          )}
          <button type="button" role="menuitem" onClick={() => act("hide")}>
            <EyeOffIcon /> Hide @{handle}
          </button>
        </div>
      )}
    </div>
  );
}

function rowClass(item: FeedItem, prefs: FeedPrefs, extra: string): string {
  const color = highlightFor(item, prefs);
  return `feed__row ${extra}${color ? ` feed__row--hl feed__row--hl-${color}` : ""}`;
}

function PostRow({
  post,
  verdict,
  now,
  prefs,
  pinned,
  onDeploy,
  onAccount,
}: {
  post: FeedPost;
  verdict: Verdict;
  now: number;
  prefs: FeedPrefs;
  pinned: boolean;
  onDeploy: Props["onDeploy"];
  onAccount: Props["onAccount"];
}) {
  const outcome = OUTCOME_COPY[verdict.outcome];
  const keywords = keywordsIn(post, prefs);
  const tweet: FeedTweet = { ...post, ...verdict };
  return (
    <li
      className={rowClass(post, prefs, `feed__row--${verdict.outcome}${post.deletedAt ? " feed__row--deleted" : ""}`)}
    >
      <TweetTooltip
        tweet={post}
        url={post.url}
        postedAt={post.createdAt}
        kind={post.kind}
        platform={post.platform}
        videoUrls={post.videoUrls}
        deletedAt={post.deletedAt}
        parent={post.parent}
        originalAuthor={post.originalAuthor}
        label={post.label}
        followers={post.followers}
        joinedAt={post.joinedAt}
        detailId={post.platform === "x" && !post.deletedAt ? post.id : null}
        extra={<VerdictLine post={post} verdict={verdict} />}
      >
        {(trigger) => (
          <a className="feed__link" href={post.url} target="_blank" rel="noopener noreferrer" {...trigger}>
            <TweetAvatar tweet={post} size="sm" />
            <span className="feed__who">
              <span className="feed__author">{post.authorName}</span>{" "}
              <span className="feed__handle">@{post.authorHandle}</span>
            </span>
            {post.platform !== "x" ? (
              <PlatformPill platform={post.platform} />
            ) : (
              post.kind !== "original" && <span className="feed__kind">{KIND_COPY[post.kind]}</span>
            )}
            {post.deletedAt && (
              <span className="feed__kind feed__kind--deleted" title={`Deleted ${formatDate(post.deletedAt)}`}>
                deleted
              </span>
            )}
            {/* On narrow screens the row wraps here: author and age above, text and outcome below. */}
            <span className="feed__break" aria-hidden="true" />
            <span className="feed__text">
              {post.text ? <Highlighted text={post.text} keywords={keywords} /> : "(no text)"}
            </span>
            {post.videoUrls.length > 0 ? (
              <PlayIcon className="feed__media" aria-label="Video" role="img" />
            ) : (
              post.mediaUrls.length > 0 && <ImageIcon className="feed__media" aria-label="Picture" role="img" />
            )}
            {outcome && (
              <span className={`badge feed__outcome feed__outcome--${verdict.outcome}`}>
                {verdict.outcome === "launching" && <span className="spinner" aria-hidden="true" />}
                {outcome}
                {verdict.rule ? ` · ${verdict.rule}` : ""}
              </span>
            )}
            <Age item={post} now={now} prefs={prefs} pinned={pinned} />
          </a>
        )}
      </TweetTooltip>
      {/* Buttons cannot sit inside the link, so they are the row's next children. */}
      <button
        type="button"
        className="icon-btn feed__deploy"
        title={`Deploy a coin from @${post.authorHandle}'s ${PLATFORM_NAMES[post.platform]} post`}
        aria-label={`Deploy a coin from @${post.authorHandle}'s post`}
        onClick={() => onDeploy(tweet)}
      >
        <LaunchIcon />
      </button>
      <RowMenu handle={post.authorHandle} prefs={prefs} onAccount={onAccount} />
    </li>
  );
}

const NOTICE_ICONS: Record<FeedNotice["type"], ReactNode> = {
  deleted: <TrashIcon />,
  profile: <EditIcon />,
  pinned: <PinIcon />,
  follow: <UserPlusIcon />,
  unfollow: <UserMinusIcon />,
};

function NoticeRow({
  notice,
  now,
  prefs,
  pinned,
  onAccount,
}: {
  notice: FeedNotice;
  now: number;
  prefs: FeedPrefs;
  pinned: boolean;
  onAccount: Props["onAccount"];
}) {
  const handle = handleOf(notice);
  const keywords = keywordsIn(notice, prefs);
  const href =
    notice.type === "deleted" || notice.type === "pinned"
      ? notice.post?.url || `https://x.com/${handle}`
      : notice.target
        ? `https://x.com/${notice.target.handle}`
        : `https://x.com/${handle}`;
  return (
    <li className={rowClass(notice, prefs, `feed__row--notice feed__row--${notice.type}`)}>
      <HoverCard className="tweet-tip" content={<NoticeCard notice={notice} />}>
        {(trigger) => (
          <a className="feed__link" href={href} target="_blank" rel="noopener noreferrer" {...trigger}>
            <TweetAvatar
              tweet={{ avatarUrl: notice.author.avatarUrl, authorName: notice.author.name, authorHandle: handle }}
              size="sm"
            />
            <span className="feed__who">
              <span className="feed__author">{notice.author.name}</span> <span className="feed__handle">@{handle}</span>
            </span>
            <span className={`feed__kind feed__kind--${notice.type}`}>
              {NOTICE_ICONS[notice.type]}
              {notice.type === "deleted"
                ? "deleted"
                : notice.type === "profile"
                  ? "profile"
                  : notice.type === "pinned"
                    ? "pinned"
                    : notice.type}
            </span>
            <span className="feed__break" aria-hidden="true" />
            <span className="feed__text">
              {/* The pill already says "deleted" or "pinned"; the row shows the post itself when it is known. */}
              {(notice.type === "deleted" || notice.type === "pinned") && notice.post?.text ? (
                <Highlighted text={notice.post.text} keywords={keywords} />
              ) : notice.type === "deleted" ? (
                "a post whose content was not on record"
              ) : (
                <Highlighted text={notice.text} keywords={keywords} />
              )}
            </span>
            <Age item={notice} now={now} prefs={prefs} pinned={pinned} />
          </a>
        )}
      </HoverCard>
      <RowMenu handle={handle} prefs={prefs} onAccount={onAccount} />
    </li>
  );
}
