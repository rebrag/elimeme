import type { Logger } from "../logger.js";
import type { AuthorProfile } from "./types.js";

/**
 * An X account's follower count and creation date. The feed reports the followers with every tweet, but a post
 * that did not come through the feed (a launch found on chain, an older record) has no such thing, and X's public
 * embed endpoint says nothing about the account. FixTweet's public API (the service behind fxtwitter.com links)
 * answers `GET /:handle` with the account's numbers, no key needed; that is what this asks.
 */
export interface ProfileFetcher {
  /** The account as the service describes it, or undefined when it would not (suspended, gone, outage). */
  fetch(handle: string): Promise<AuthorProfile | undefined>;
}

export const FX_PROFILE_URL = "https://api.fxtwitter.com";

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function count(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;
}

/** X's "Fri Nov 03 15:05:06 +0000 2017", or an epoch in milliseconds, as ISO. */
function isoDate(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const ms = typeof v === "number" ? v : Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Parses FixTweet's answer: `{ code: 200, user: { followers, joined, ... } }`; anything else is no profile. */
export function parseFxProfile(json: unknown): AuthorProfile | undefined {
  if (!isRec(json) || !isRec(json["user"])) return undefined;
  const user = json["user"];
  const profile = { followers: count(user["followers"]), joinedAt: isoDate(user["joined"]) };
  return profile.followers === null && profile.joinedAt === null ? undefined : profile;
}

/**
 * FixTweet answers 404 for an account that exists now and then, under a burst of requests in particular; one
 * more try a moment later is what tells a flake from a gone account.
 */
export class FxProfileFetcher implements ProfileFetcher {
  constructor(
    private readonly log: Logger,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 5000,
    private readonly baseUrl = FX_PROFILE_URL,
    private readonly retryDelayMs = 400,
  ) {}

  async fetch(handle: string): Promise<AuthorProfile | undefined> {
    const first = await this.once(handle);
    if (first.status !== 404) return first.profile;
    await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs));
    const second = await this.once(handle, "retry");
    return second.profile;
  }

  private async once(
    handle: string,
    attempt: "first" | "retry" = "first",
  ): Promise<{ profile: AuthorProfile | undefined; status: number | null }> {
    const started = Date.now();
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/${encodeURIComponent(handle)}`, {
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { accept: "application/json", "user-agent": "elimeme-dashboard (+https://github.com/rebrag)" },
      });
      if (!res.ok) {
        this.log.warn({ handle, status: res.status, attempt }, "profile lookup failed");
        return { profile: undefined, status: res.status };
      }
      const profile = parseFxProfile(await res.json());
      this.log.info({ handle, ms: Date.now() - started, found: profile !== undefined, attempt }, "profile lookup");
      return { profile, status: res.status };
    } catch (err) {
      this.log.warn({ handle, err: (err as Error).message, attempt }, "profile lookup failed");
      return { profile: undefined, status: null };
    }
  }
}
