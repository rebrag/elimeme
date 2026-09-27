import type { ProfileFetcher } from "../feed/profile.js";
import type { AuthorProfile } from "../feed/types.js";
import type { Logger } from "../logger.js";
import type { DashboardStore } from "./store.js";

/** A profile is asked for again this long after it was last fetched: follower counts drift, slowly. */
export const PROFILE_TTL_MS = 24 * 60 * 60_000;
/** An account the service would not describe is asked about again this often. */
export const PROFILE_RETRY_MS = 60 * 60_000;

export interface ProfileServiceDeps {
  store: DashboardStore;
  fetcher: ProfileFetcher;
  log: Logger;
  now?: () => number;
}

/**
 * Author profiles by handle, from the store or the profile service (then kept for a day). The store's copy is
 * served past its day while a fresh one is fetched, so a preview never waits on a lookup twice; a miss is
 * remembered in memory so a page polling every few seconds cannot hammer the service.
 */
export class ProfileService {
  private readonly misses = new Map<string, number>();
  /** Lookups under way, so a page asking for twenty posts by one author at once makes one call. */
  private readonly inFlight = new Map<string, Promise<AuthorProfile | null>>();
  private readonly now: () => number;

  constructor(private readonly d: ProfileServiceDeps) {
    this.now = d.now ?? Date.now;
  }

  async get(handle: string): Promise<AuthorProfile | null> {
    const key = handle.toLowerCase();
    const cached = this.d.store.getProfile(key);
    if (cached && this.now() - Date.parse(cached.fetchedAt) < PROFILE_TTL_MS) return strip(cached);
    const lastMiss = this.misses.get(key);
    if (lastMiss !== undefined && this.now() - lastMiss < PROFILE_RETRY_MS) return cached ? strip(cached) : null;
    let pending = this.inFlight.get(key);
    if (!pending) {
      pending = this.lookup(key, cached).finally(() => this.inFlight.delete(key));
      this.inFlight.set(key, pending);
    }
    return pending;
  }

  private async lookup(key: string, cached: ReturnType<DashboardStore["getProfile"]>): Promise<AuthorProfile | null> {
    const fetched = await this.d.fetcher.fetch(key);
    if (!fetched) {
      this.misses.set(key, this.now());
      if (cached) this.d.log.info({ handle: key }, "profile lookup failed; keeping the older numbers");
      return cached ? strip(cached) : null;
    }
    this.misses.delete(key);
    return strip(this.d.store.putProfile(key, fetched, new Date(this.now()).toISOString()));
  }
}

function strip(record: AuthorProfile & { fetchedAt: string }): AuthorProfile {
  return { followers: record.followers, joinedAt: record.joinedAt };
}
