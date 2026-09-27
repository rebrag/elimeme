import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DashboardStore } from "../src/dashboard/store.js";
import { TWEET_VIEW_VERSION, TweetService, toTweetView, tweetEventFromView } from "../src/dashboard/tweets.js";
import type { TweetDetail } from "../src/feed/types.js";

const detail: TweetDetail = {
  id: "10",
  url: "https://x.com/toly/status/10",
  authorHandle: "toly",
  authorName: "toly",
  avatarUrl: "https://pbs.twimg.com/profile_images/1/t.jpg",
  verified: true,
  createdAt: "2026-09-26T23:25:48.000Z",
  text: "They Kant explain it",
  mediaUrls: [],
  stats: { likes: 1, replies: 0, retweets: null, views: null },
  kind: "quote",
  replyTo: null,
  parent: {
    id: "9",
    url: "https://x.com/tib/status/9",
    authorHandle: "tib",
    authorName: "Tib",
    avatarUrl: "https://pbs.twimg.com/profile_images/2/b.jpg",
    verified: true,
    createdAt: "2026-09-26T02:48:12.000Z",
    text: "Can someone explain",
    mediaUrls: ["https://pbs.twimg.com/media/m.jpg"],
    stats: { likes: 387, replies: 81, retweets: 24, views: null },
  },
};

describe("TweetService", () => {
  let dir: string;
  let store: DashboardStore;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-tweets-"));
    store = new DashboardStore(dir);
    await store.load();
  });
  afterEach(async () => {
    await store.flush();
    await rm(dir, { recursive: true, force: true });
  });

  const service = (
    fetch: (id: string) => Promise<TweetDetail | undefined>,
    now = () => 1_000_000,
    profile: { followers: number | null; joinedAt: string | null } | null = null,
  ) => {
    const fetcher = { fetch: vi.fn(fetch) };
    const profiles = { get: vi.fn(() => Promise.resolve(profile)) };
    const log = { info: vi.fn(), warn: vi.fn() } as never;
    return { service: new TweetService({ store, fetcher, profiles, log, now }), fetcher, profiles };
  };

  it("lays the author's profile over every post it serves, from the store or from X", async () => {
    const profile = { followers: 12_345, joinedAt: "2017-11-03T15:05:06.000Z" };
    const { service: s, profiles } = service(() => Promise.resolve(detail), undefined, profile);
    expect((await s.get("10"))?.profile).toEqual(profile);
    expect((await s.get("10"))?.profile).toEqual(profile);
    expect(profiles.get).toHaveBeenCalledTimes(2);
    expect(profiles.get).toHaveBeenCalledWith("toly");
    // The record itself keeps no profile: it is looked up on read, so the numbers stay current.
    expect(store.getTweet("10")).not.toHaveProperty("profile");
  });

  it("fetches a post once and serves the stored copy after that", async () => {
    const { service: s, fetcher } = service(() => Promise.resolve(detail));
    const first = await s.get("10");
    expect(first).toMatchObject({ ...toTweetView(detail), version: TWEET_VIEW_VERSION });
    expect(await s.get("10")).toEqual(first);
    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
  });

  it("holds a miss for ten minutes before asking X again", async () => {
    let t = 1_000_000;
    const { service: s, fetcher } = service(
      () => Promise.resolve(undefined),
      () => t,
    );
    expect(await s.get("10")).toBeNull();
    t += 9 * 60_000;
    expect(await s.get("10")).toBeNull();
    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
    t += 2 * 60_000;
    expect(await s.get("10")).toBeNull();
    expect(fetcher.fetch).toHaveBeenCalledTimes(2);
  });

  it("fetches a record from an older build once more, and keeps it when X no longer serves the post", async () => {
    const old = {
      ...toTweetView(detail),
      version: 1,
      stats: null,
      parent: null,
      kind: "original" as const,
      fetchedAt: "2026-09-01T00:00:00.000Z",
    };
    // Written the way an older build would have: no version stamp.
    store.putTweet(old);
    Object.assign(store.getTweet("10")!, { version: 1 });

    let t = 1_000_000;
    const gone = service(
      () => Promise.resolve(undefined),
      () => t,
    );
    expect(await gone.service.get("10")).toMatchObject({ version: 1, stats: null });
    t += 60_000;
    expect(await gone.service.get("10")).toMatchObject({ version: 1 });
    expect(gone.fetcher.fetch).toHaveBeenCalledTimes(1);

    const back = service(() => Promise.resolve(detail));
    const upgraded = await back.service.get("10");
    expect(upgraded).toMatchObject({ version: TWEET_VIEW_VERSION, stats: { likes: 1 }, kind: "quote" });
    expect(upgraded?.parent?.stats).toEqual({ likes: 387, replies: 81, retweets: 24, views: null });
    expect(await back.service.get("10")).toEqual(upgraded);
    expect(back.fetcher.fetch).toHaveBeenCalledTimes(1);
  });

  it("turns a stored post back into a feed event for the namer", () => {
    const view = { ...toTweetView(detail), version: TWEET_VIEW_VERSION, fetchedAt: "now", profile: null };
    const event = tweetEventFromView(view);
    expect(event).toMatchObject({
      id: "10",
      authorHandle: "toly",
      verified: true,
      kind: "quote",
      text: "They Kant explain it",
      parent: {
        id: "9",
        authorHandle: "tib",
        text: "Can someone explain",
        mediaUrls: ["https://pbs.twimg.com/media/m.jpg"],
      },
    });
    expect(event.createdAt.toISOString()).toBe("2026-09-26T23:25:48.000Z");
    expect(event.parent?.avatarUrl).toBe("https://pbs.twimg.com/profile_images/2/b.jpg");
  });
});
