import type { Logger } from "../logger.js";
import type { ParentTweet } from "./types.js";

/**
 * Looks up the post a reply answers (or a quote wraps) through X's public embed endpoint.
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

/** Parses a tweet-result payload. Tombstones (deleted or protected posts) have no id and yield undefined. */
export function parseSyndicationTweet(json: unknown): ParentTweet | undefined {
  if (!isRec(json)) return undefined;
  const id = str(json["id_str"]);
  const user = json["user"];
  const handle = isRec(user) ? str(user["screen_name"]) : undefined;
  if (!id || !handle) return undefined;
  const authorHandle = handle.replace(/^@/, "").toLowerCase();
  return {
    id,
    url: `https://x.com/${authorHandle}/status/${id}`,
    authorHandle,
    authorName: (isRec(user) ? str(user["name"]) : undefined) ?? handle,
    avatarUrl: isRec(user) ? str(user["profile_image_url_https"]) : undefined,
    createdAt: isoDate(json["created_at"]),
    text: str(json["text"]) ?? "",
    mediaUrls: photoUrls(json),
  };
}

export interface ParentFetcher {
  fetch(id: string): Promise<ParentTweet | undefined>;
}

export class SyndicationParentFetcher implements ParentFetcher {
  constructor(
    private readonly log: Logger,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 3000,
  ) {}

  async fetch(id: string): Promise<ParentTweet | undefined> {
    const started = Date.now();
    try {
      const res = await this.fetchImpl(syndicationUrl(id), {
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { accept: "application/json" },
      });
      if (!res.ok) {
        this.log.warn({ id, status: res.status }, "parent tweet lookup failed");
        return undefined;
      }
      const parent = parseSyndicationTweet(await res.json());
      this.log.info({ id, ms: Date.now() - started, found: parent !== undefined }, "parent tweet lookup");
      return parent;
    } catch (err) {
      this.log.warn({ id, err: (err as Error).message }, "parent tweet lookup failed");
      return undefined;
    }
  }
}
