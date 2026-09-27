import type { TweetFetcher } from "../feed/parent.js";
import type { ParentTweet, TweetDetail, TweetEvent } from "../feed/types.js";
import type { Logger } from "../logger.js";
import type { ProfileService } from "./profiles.js";
import type { DashboardStore, StoredTweet } from "./store.js";
import type { NestedTweetView, TweetView } from "./types.js";

/** Bumped when a fetched record gains fields; a cached record from an older version is fetched once more. */
export const TWEET_VIEW_VERSION = 2;
/** A tweet X would not serve (deleted, protected, outage) is retried this often. */
const TWEET_RETRY_MS = 10 * 60_000;

function nested(p: ParentTweet): NestedTweetView {
  return {
    id: p.id,
    url: p.url,
    text: p.text,
    authorName: p.authorName,
    authorHandle: p.authorHandle,
    avatarUrl: p.avatarUrl ?? null,
    verified: p.verified ?? false,
    mediaUrls: p.mediaUrls,
    createdAt: p.createdAt ?? null,
    stats: p.stats ?? null,
  };
}

/** The wire shape of a fetched post, minus the stamps the store adds and the profile laid over on read. */
export function toTweetView(d: TweetDetail): Omit<StoredTweet, "fetchedAt" | "version"> {
  return {
    id: d.id,
    url: d.url,
    text: d.text,
    authorName: d.authorName,
    authorHandle: d.authorHandle,
    avatarUrl: d.avatarUrl ?? null,
    verified: d.verified,
    mediaUrls: d.mediaUrls,
    kind: d.kind,
    createdAt: d.createdAt ?? null,
    stats: d.stats,
    replyTo: d.replyTo,
    parent: d.parent ? nested(d.parent) : null,
  };
}

/** A stored post as the feed would have delivered it, for the namer and the launcher. */
export function tweetEventFromView(view: TweetView): TweetEvent {
  const parent: ParentTweet | undefined = view.parent
    ? {
        id: view.parent.id,
        url: view.parent.url,
        authorHandle: view.parent.authorHandle,
        authorName: view.parent.authorName,
        avatarUrl: view.parent.avatarUrl ?? undefined,
        verified: view.parent.verified,
        createdAt: view.parent.createdAt ?? undefined,
        text: view.parent.text,
        mediaUrls: view.parent.mediaUrls,
        stats: view.parent.stats ?? undefined,
      }
    : undefined;
  const now = new Date();
  return {
    id: view.id,
    url: view.url,
    authorHandle: view.authorHandle,
    authorName: view.authorName,
    avatarUrl: view.avatarUrl ?? undefined,
    verified: view.verified,
    text: view.text,
    mediaUrls: view.mediaUrls,
    kind: view.kind,
    parent,
    createdAt: view.createdAt ? new Date(view.createdAt) : now,
    receivedAt: now,
    raw: null,
  };
}

export interface TweetServiceDeps {
  store: DashboardStore;
  /** X's public embed endpoint in production. */
  fetcher: TweetFetcher;
  /** The author's followers and join date, which the embed endpoint does not carry. */
  profiles: Pick<ProfileService, "get">;
  log: Logger;
  now?: () => number;
}

/**
 * Posts by id, from the store or X (then stored for good: posts do not change), each served with its author's
 * profile as last looked up. A record fetched by an older build lacks the counts and the nested post, so it is
 * fetched once more; when X will not serve it any more the old record stays. A miss is not retried for a while,
 * so a page polling every few seconds cannot hammer X.
 */
export class TweetService {
  private readonly misses = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly d: TweetServiceDeps) {
    this.now = d.now ?? Date.now;
  }

  async get(id: string): Promise<TweetView | null> {
    const record = await this.record(id);
    if (!record) return null;
    return { ...record, profile: await this.d.profiles.get(record.authorHandle) };
  }

  private async record(id: string): Promise<StoredTweet | null> {
    const cached = this.d.store.getTweet(id);
    if (cached && cached.version >= TWEET_VIEW_VERSION) return cached;
    const lastMiss = this.misses.get(id);
    if (lastMiss !== undefined && this.now() - lastMiss < TWEET_RETRY_MS) return cached ?? null;
    const detail = await this.d.fetcher.fetch(id);
    if (!detail) {
      this.misses.set(id, this.now());
      if (cached) this.d.log.info({ id }, "tweet no longer served by X; keeping the older record");
      return cached ?? null;
    }
    this.misses.delete(id);
    return this.d.store.putTweet(toTweetView(detail));
  }
}
