import type { Logger } from "../logger.js";
import type { ParentTweet, TweetDetail, TweetStats } from "./types.js";

/**
 * Looks up a post through X's public embed endpoint: the post a reply answers (or a quote wraps) for the launcher,
 * and any post the dashboard wants to show in full.
 * The j7tracker payload only names the parent (id, handle), so the parent's text and pictures come from here.
 * Best effort: any failure returns undefined and the launch goes on with the reply alone.
 */

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim().length > 0 ? v : undefined;
}

/** A count the payload carries; null when absent, since zero and unknown look different on a card. */
function count(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
}

/** The token the embed widget derives from the id; the endpoint refuses requests without it. */
export function syndicationToken(id: string): string {
  return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "");
}

export function syndicationUrl(id: string): string {
  return `https://cdn.syndication.twimg.com/tweet-result?id=${encodeURIComponent(id)}&token=${syndicationToken(id)}`;
}

function photoUrls(obj: Rec): string[] {
  const out = new Set<string>();
  const photos = obj["photos"];
  if (Array.isArray(photos)) {
    for (const p of photos)
      if (isRec(p)) for (const k of ["url", "expandedUrl"]) if (str(p[k])) out.add(p[k] as string);
  }
  const details = obj["mediaDetails"];
  if (Array.isArray(details)) {
    for (const m of details) {
      if (isRec(m) && m["type"] === "photo" && str(m["media_url_https"])) out.add(m["media_url_https"] as string);
    }
  }
  return [...out];
}

/** A date the payload carries, normalized to ISO; undefined when absent or unparseable. */
function isoDate(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

/**
 * The counts a post carries. The top-level post says `conversation_count` for its replies and never its reposts;
 * a nested post (quoted, or answered) says `reply_count` and `retweet_count`.
 */
function statsOf(obj: Rec): TweetStats {
  return {
    likes: count(obj["favorite_count"]),
    replies: count(obj["conversation_count"]) ?? count(obj["reply_count"]),
    retweets: count(obj["retweet_count"]),
    views: null,
  };
}

/** The fields every post in the payload has, top-level or nested. Tombstones have no id and yield undefined. */
function parseCore(obj: unknown): (ParentTweet & { verified: boolean; stats: TweetStats }) | undefined {
  if (!isRec(obj)) return undefined;
  const id = str(obj["id_str"]);
  const user = obj["user"];
  const handle = isRec(user) ? str(user["screen_name"]) : undefined;
  if (!id || !handle) return undefined;
  const authorHandle = handle.replace(/^@/, "").toLowerCase();
  return {
    id,
    url: `https://x.com/${authorHandle}/status/${id}`,
    authorHandle,
    authorName: (isRec(user) ? str(user["name"]) : undefined) ?? handle,
    avatarUrl: isRec(user) ? str(user["profile_image_url_https"]) : undefined,
    verified: isRec(user) && (user["is_blue_verified"] === true || user["verified"] === true),
    createdAt: isoDate(obj["created_at"]),
    text: str(obj["text"]) ?? "",
    mediaUrls: photoUrls(obj),
    stats: statsOf(obj),
  };
}

/** Parses a tweet-result payload. Tombstones (deleted or protected posts) have no id and yield undefined. */
export function parseSyndicationTweet(json: unknown): TweetDetail | undefined {
  const core = parseCore(json);
  if (!core || !isRec(json)) return undefined;
  const replyHandle = str(json["in_reply_to_screen_name"]);
  const replyId = str(json["in_reply_to_status_id_str"]);
  const quoted = parseCore(json["quoted_tweet"]);
  const answered = parseCore(json["parent"]);
  const replyTo = replyHandle && replyId ? { handle: replyHandle.replace(/^@/, "").toLowerCase(), id: replyId } : null;
  return {
    ...core,
    kind: quoted ? "quote" : replyTo || answered ? "reply" : "original",
    replyTo,
    parent: quoted ?? answered ?? null,
  };
}

/** What the launcher needs of a parent post. */
export interface ParentFetcher {
  fetch(id: string): Promise<ParentTweet | undefined>;
}

/** What the dashboard shows of any post: the parent's fields plus counts, context and the nested post. */
export interface TweetFetcher extends ParentFetcher {
  fetch(id: string): Promise<TweetDetail | undefined>;
}

export class SyndicationParentFetcher implements TweetFetcher {
  constructor(
    private readonly log: Logger,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 3000,
  ) {}

  async fetch(id: string): Promise<TweetDetail | undefined> {
    const started = Date.now();
    try {
      const res = await this.fetchImpl(syndicationUrl(id), {
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { accept: "application/json" },
      });
      if (!res.ok) {
        this.log.warn({ id, status: res.status }, "tweet lookup failed");
        return undefined;
      }
      const tweet = parseSyndicationTweet(await res.json());
      this.log.info({ id, ms: Date.now() - started, found: tweet !== undefined }, "tweet lookup");
      return tweet;
    } catch (err) {
      this.log.warn({ id, err: (err as Error).message }, "tweet lookup failed");
      return undefined;
    }
  }
}
