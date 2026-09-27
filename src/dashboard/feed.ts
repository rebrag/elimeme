/**
 * The dashboard's own feed: its own socket to j7tracker, so the page shows what the feed delivers whether or not
 * a bot is running, plus the non-post events (deletions, profile changes, follows) and the posts from the other
 * platforms, none of which the bot acts on. The last FEED_LIMIT items live in memory and in STATE_DIR/feed.json;
 * every change goes out to the page's event stream, whose first frame is the whole snapshot.
 *
 * Two sockets on one login are fine: j7tracker delivers to both and drops neither (checked 2026-09-26).
 */
import { J7Feed, type FeedUpdate, type J7FeedEvents, type J7FeedOptions } from "../feed/j7tracker.js";
import type { FeedNotice } from "../feed/notices.js";
import type { ParentTweet, TweetEvent } from "../feed/types.js";
import type { Logger } from "../logger.js";
import { feedTweetOf } from "../runtime/status.js";
import { FEED_LIMIT, type FeedStore } from "./feed-store.js";
import type { FeedItem, FeedPost, FeedSnapshot, FeedStatus, FeedStreamEvent } from "./types.js";

/** The slice of J7Feed the service drives, so a test can hand in an emitter of its own. */
export interface FeedSource {
  connect(): void;
  disconnect(): void;
  on<K extends keyof J7FeedEvents>(event: K, listener: (...args: J7FeedEvents[K]) => void): unknown;
}

export interface FeedServiceDeps {
  /** Without it nothing connects and the status says why. */
  jwt: string | undefined;
  url: string;
  path?: string | undefined;
  store: Pick<FeedStore, "load" | "save" | "flush">;
  log: Logger;
  source?: (opts: J7FeedOptions, log: Logger) => FeedSource;
  now?: () => number;
}

export type FeedListener = (event: FeedStreamEvent) => void;

/** A stream event before its number is stamped on; distributes over the union, unlike a plain Omit. */
type FeedChange = FeedStreamEvent extends infer E ? (E extends { seq: number } ? Omit<E, "seq"> : never) : never;

/** A stored post as the feed delivered it, for the namer and the launcher (a manual deploy off any platform). */
export function tweetEventFromPost(post: FeedPost): TweetEvent {
  const parent: ParentTweet | undefined = post.parent
    ? {
        id: post.parent.id,
        url: post.parent.url,
        authorHandle: post.parent.authorHandle,
        authorName: post.parent.authorName,
        avatarUrl: post.parent.avatarUrl ?? undefined,
        verified: post.parent.verified,
        createdAt: post.parent.createdAt ?? undefined,
        text: post.parent.text,
        mediaUrls: post.parent.mediaUrls,
        stats: post.parent.stats ?? undefined,
      }
    : undefined;
  return {
    id: post.id,
    url: post.url,
    authorHandle: post.authorHandle,
    authorName: post.authorName,
    avatarUrl: post.avatarUrl ?? undefined,
    verified: post.verified,
    label: post.label ?? undefined,
    followers: post.followers ?? undefined,
    joinedAt: post.joinedAt ?? undefined,
    text: post.text,
    mediaUrls: post.mediaUrls,
    videoUrls: post.videoUrls,
    kind: post.kind,
    platform: post.platform,
    parent,
    originalAuthor: post.originalAuthor
      ? {
          handle: post.originalAuthor.handle,
          name: post.originalAuthor.name,
          avatarUrl: post.originalAuthor.avatarUrl ?? undefined,
          verified: post.originalAuthor.verified,
        }
      : undefined,
    createdAt: new Date(post.createdAt),
    receivedAt: new Date(post.receivedAt),
    raw: null,
  };
}

function isPost(item: FeedItem): item is FeedPost {
  return item.type === "post";
}

export class FeedService {
  private items: FeedItem[] = [];
  private status: FeedStatus = {
    connected: false,
    connectedAt: null,
    lastEventAt: null,
    lastItemAt: null,
    error: null,
  };
  private seq = 0;
  private readonly listeners = new Set<FeedListener>();
  private source: FeedSource | undefined;
  private readonly now: () => number;

  constructor(private readonly d: FeedServiceDeps) {
    this.now = d.now ?? Date.now;
  }

  /** Loads what was kept, then connects; without a token the status says so and nothing connects. */
  async start(): Promise<void> {
    this.items = this.sorted(await this.d.store.load());
    if (this.items.length > 0) this.d.log.info({ items: this.items.length }, "feed restored from disk");
    if (!this.d.jwt) {
      this.setStatus({ error: "J7_JWT is not set; the feed needs a j7tracker session token" });
      this.d.log.warn("J7_JWT is not set; the dashboard feed stays empty");
      return;
    }
    const opts: J7FeedOptions = { url: this.d.url, jwt: this.d.jwt, path: this.d.path };
    const source = this.d.source ? this.d.source(opts, this.d.log) : new J7Feed(opts, this.d.log);
    this.source = source;
    source.on("connected", () => this.setStatus({ connected: true, connectedAt: this.stamp(), error: null }));
    source.on("disconnected", (reason) => this.setStatus({ connected: false, error: `disconnected: ${reason}` }));
    source.on("error", (err) => this.setStatus({ error: err.message }));
    source.on("backlog", (tweets) => this.onBacklog(tweets));
    source.on("tweet", (tweet) => this.onTweet(tweet));
    source.on("notice", (notice) => this.onNotice(notice));
    source.on("update", (update) => this.onUpdate(update));
    source.connect();
  }

  async stop(): Promise<void> {
    this.source?.disconnect();
    this.source = undefined;
    await this.d.store.flush();
  }

  snapshot(): FeedSnapshot {
    return { seq: this.seq, status: { ...this.status }, items: this.items.map(copy) };
  }

  subscribe(listener: FeedListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** A post the feed delivered, by id, for a manual deploy. */
  post(id: string): FeedPost | undefined {
    const item = this.items.find((i) => i.id === id);
    return item && isPost(item) ? copy(item) : undefined;
  }

  // ---- socket events ----

  private onBacklog(tweets: readonly TweetEvent[]): void {
    const known = new Set(this.items.map((i) => i.id));
    let added = 0;
    for (const tweet of tweets) {
      if (known.has(tweet.id)) continue;
      known.add(tweet.id);
      const post = this.toPost(tweet, true);
      // History carries no delivery time of its own; the post's own time keeps the order right.
      post.receivedAt = post.createdAt;
      this.items.push(post);
      added += 1;
    }
    this.status = { ...this.status, lastEventAt: this.stamp() };
    this.items = this.sorted(this.items);
    this.d.log.info({ received: tweets.length, added }, "feed backlog merged");
    this.d.store.save(this.items);
    this.broadcast({ type: "snapshot", snapshot: this.snapshot() });
  }

  private onTweet(tweet: TweetEvent): void {
    const at = this.stamp();
    this.status = { ...this.status, lastEventAt: at };
    if (this.items.some((i) => i.id === tweet.id)) return;
    const post = this.toPost(tweet, false);
    this.add(post);
  }

  private onNotice(notice: FeedNotice): void {
    this.status = { ...this.status, lastEventAt: this.stamp() };
    if (this.items.some((i) => i.id === notice.id)) return;
    this.add(notice);
  }

  private onUpdate(update: FeedUpdate): void {
    this.status = { ...this.status, lastEventAt: this.stamp() };
    switch (update.kind) {
      case "video": {
        const post = this.items.find(
          (i): i is FeedPost => isPost(i) && i.platform === update.platform && i.videoUrls.length === 0,
        );
        if (post) this.patch(post, { videoUrls: [update.videoUrl] });
        return;
      }
      case "image": {
        const post = this.findPost(update.id);
        if (post)
          this.patch(post, { mediaUrls: [update.imageUrl, ...post.mediaUrls.filter((u) => u !== update.imageUrl)] });
        return;
      }
      case "replace": {
        const post = this.findPost(update.tweet.id);
        if (!post) return;
        const next = this.toPost(update.tweet, post.backlog);
        this.patch(post, { ...next, receivedAt: post.receivedAt, deletedAt: post.deletedAt });
        return;
      }
      case "removed": {
        const post = this.findPost(update.id);
        if (post && !post.deletedAt) this.patch(post, { deletedAt: update.at });
        const author =
          update.author ??
          (post
            ? {
                handle: post.authorHandle,
                name: post.authorName,
                avatarUrl: post.avatarUrl,
                verified: post.verified,
                followers: post.followers,
                bio: null,
              }
            : null);
        if (!author) return;
        const id = `deleted_${update.id}`;
        if (this.items.some((i) => i.id === id)) return;
        this.add({
          type: "deleted",
          id,
          at: update.at,
          receivedAt: this.stamp(),
          author,
          text: "deleted a post",
          changes: [],
          target: null,
          before: null,
          post:
            update.post ??
            (post
              ? {
                  id: post.id,
                  url: post.url,
                  text: post.text,
                  mediaUrls: post.mediaUrls,
                  authorHandle: post.authorHandle,
                  authorName: post.authorName,
                }
              : null),
        });
        return;
      }
    }
  }

  // ---- the list ----

  private toPost(tweet: TweetEvent, backlog: boolean): FeedPost {
    return { ...feedTweetOf(tweet), type: "post", backlog, deletedAt: null };
  }

  private add(item: FeedItem): void {
    this.items = [item, ...this.items].slice(0, FEED_LIMIT);
    this.status = { ...this.status, lastItemAt: this.stamp() };
    this.d.store.save(this.items);
    this.broadcast({ type: "item", item: copy(item) });
  }

  private findPost(id: string): FeedPost | undefined {
    return this.items.find((i): i is FeedPost => isPost(i) && i.id === id);
  }

  private patch(post: FeedPost, patch: Partial<FeedPost>): void {
    this.items = this.items.map((i) => (i.id === post.id ? ({ ...i, ...patch } as FeedPost) : i));
    this.d.store.save(this.items);
    this.broadcast({ type: "patch", id: post.id, patch });
  }

  private sorted(items: FeedItem[]): FeedItem[] {
    return [...items].sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt)).slice(0, FEED_LIMIT);
  }

  private setStatus(patch: Partial<FeedStatus>): void {
    this.status = { ...this.status, ...patch, lastEventAt: this.stamp() };
    this.broadcast({ type: "status", status: { ...this.status } });
  }

  private broadcast(event: FeedChange): void {
    this.seq += 1;
    const full: FeedStreamEvent = { seq: this.seq, ...event };
    for (const listener of this.listeners) {
      try {
        listener(full);
      } catch (err) {
        this.d.log.warn({ err: (err as Error).message }, "feed listener failed");
      }
    }
  }

  private stamp(): string {
    return new Date(this.now()).toISOString();
  }
}

/** Items are handed out as copies, so a listener cannot change what the service keeps. */
function copy<T extends FeedItem>(item: T): T {
  return structuredClone(item);
}
