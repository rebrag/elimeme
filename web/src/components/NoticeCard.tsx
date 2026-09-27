import type { FeedNotice, NoticeAccount } from "../../../src/dashboard/types.js";
import { useNow } from "../hooks/useNow.js";
import { formatCount, formatDate, timeAgo } from "../lib/format.js";
import { ExternalIcon, VerifiedIcon, XIcon } from "./Icons.js";
import { TweetAvatar } from "./TweetPreview.js";

function Account({ account, size = "md" }: { account: NoticeAccount; size?: "sm" | "md" }) {
  return (
    <span className="notice-card__account">
      <TweetAvatar
        tweet={{ avatarUrl: account.avatarUrl, authorName: account.name, authorHandle: account.handle }}
        size={size}
      />
      <span className="tweet-card__who">
        <span className="tweet-card__name">
          <span className="tweet-card__author">{account.name}</span>
          {account.verified && <VerifiedIcon className="tweet-card__verified" aria-label="Verified" role="img" />}
        </span>
        <span className="tweet-card__handle">
          @{account.handle}
          {account.followers !== null ? ` · ${formatCount(account.followers)} followers` : ""}
        </span>
      </span>
    </span>
  );
}

/** A profile change, a pin, a follow or a deletion as a card: who, what, and the details the event carried. */
export function NoticeCard({ notice }: { notice: FeedNotice }) {
  const now = useNow();
  const profileUrl = `https://x.com/${notice.author.handle}`;
  return (
    <article className="tweet-card notice-card">
      <header className="tweet-card__head">
        <Account account={notice.author} />
        <a
          className="tweet-card__open"
          href={profileUrl}
          target="_blank"
          rel="noopener noreferrer"
          title="Open the profile on X"
          aria-label="Open the profile on X"
        >
          <XIcon className="tweet-card__x" />
          <ExternalIcon />
        </a>
      </header>
      <p className="tweet-card__context">
        {notice.text} · {timeAgo(notice.at, now)}
      </p>
      {notice.type === "profile" && (
        <dl className="notice-card__changes">
          {notice.changes.includes("name") && (
            <div>
              <dt>Name</dt>
              <dd>
                {notice.before && <s>{notice.before.name}</s>} {notice.author.name}
              </dd>
            </div>
          )}
          {notice.changes.includes("bio") && (
            <div>
              <dt>Bio</dt>
              <dd>
                {notice.before?.bio && <s>{notice.before.bio}</s>} {notice.author.bio ?? "(none)"}
              </dd>
            </div>
          )}
          {notice.changes.includes("avatar") && (
            <div>
              <dt>Picture</dt>
              <dd className="notice-card__avatars">
                {notice.before && (
                  <TweetAvatar
                    tweet={{ avatarUrl: notice.before.avatarUrl, authorName: "", authorHandle: notice.author.handle }}
                  />
                )}
                <span aria-hidden="true">→</span>
                <TweetAvatar
                  tweet={{ avatarUrl: notice.author.avatarUrl, authorName: "", authorHandle: notice.author.handle }}
                />
              </dd>
            </div>
          )}
          {notice.changes
            .filter((c) => c !== "name" && c !== "bio" && c !== "avatar")
            .map((c) => (
              <div key={c}>
                <dt>
                  {c[0]?.toUpperCase()}
                  {c.slice(1)}
                </dt>
                <dd>changed</dd>
              </div>
            ))}
        </dl>
      )}
      {(notice.type === "follow" || notice.type === "unfollow") && notice.target && (
        <div className="tweet-card__parent notice-card__target">
          <Account account={notice.target} size="sm" />
          {notice.target.bio && <p className="tweet-card__parent-text">{notice.target.bio}</p>}
        </div>
      )}
      {(notice.type === "deleted" || notice.type === "pinned") && notice.post && (
        <div className="tweet-card__parent">
          <p className={`tweet-card__parent-text${notice.type === "deleted" ? " notice-card__gone" : ""}`}>
            {notice.post.text || <span className="tweet-card__text--muted">(no text)</span>}
          </p>
          {notice.post.mediaUrls.length > 0 && (
            <div className={`tweet-card__media tweet-card__media--${Math.min(4, notice.post.mediaUrls.length)}`}>
              {notice.post.mediaUrls.slice(0, 4).map((src) => (
                <img key={src} src={src} alt="" loading="lazy" />
              ))}
            </div>
          )}
        </div>
      )}
      {notice.type === "deleted" && !notice.post && (
        <p className="tweet-card__text tweet-card__text--muted">The post's content was not on record.</p>
      )}
      <footer className="tweet-card__foot">
        <time className="tweet-card__time" dateTime={notice.at}>
          {formatDate(notice.at)}
        </time>
      </footer>
    </article>
  );
}
