import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TweetEvent } from "../src/feed/types.js";
import { startHeartbeat } from "../src/runtime/heartbeat.js";
import { readInstance, writeControl, type Control } from "../src/runtime/registry.js";
import { BotStatus, FEED_RECENT_LIMIT } from "../src/runtime/status.js";

const identity = {
  instanceId: "i",
  launchId: "l",
  pid: 4242,
  startedAt: "2026-09-19T09:00:00.000Z",
  cwd: "C:/repo",
  stateDir: "C:/repo/state",
  rulesFile: "C:/repo/rules.yaml",
  cacheDir: "C:/repo/cache",
  logFile: null,
  wallet: "0xabc",
  envLive: false,
  build: { sha: null, shortSha: null, branch: null, dirty: null, worktree: null, packageVersion: "0.1.0" },
};

function tweet(id: string, over: Partial<TweetEvent> = {}): TweetEvent {
  return {
    id,
    url: `https://x.com/alice/status/${id}`,
    authorHandle: "alice",
    authorName: "Alice",
    avatarUrl: "https://pbs.twimg.com/profile_images/1/a.jpg",
    text: `tweet ${id}`,
    mediaUrls: ["https://pbs.twimg.com/media/a.jpg"],
    kind: "original",
    createdAt: new Date("2026-09-19T09:59:00.000Z"),
    receivedAt: new Date("2026-09-19T09:59:01.000Z"),
    raw: {},
    ...over,
  };
}

describe("heartbeat", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-heartbeat-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("publishes the status each tick, triggers a stop once, and withdraws on stop", async () => {
    const status = new BotStatus(identity);
    const stops: Control[] = [];
    const hb = startHeartbeat({
      dir,
      status,
      onStop: (c) => void stops.push(c),
      log: pino({ level: "silent" }),
      intervalMs: 60_000,
    });
    await hb.tick();
    expect((await readInstance(dir, 4242))?.phase).toBe("starting");

    status.setPhase("running");
    status.feedConnected(true);
    status.tweetSeen(tweet("1"));
    status.launchStarted();
    status.failed("boom");
    await hb.tick();
    const rec = await readInstance(dir, 4242);
    expect(rec).toMatchObject({
      phase: "running",
      inFlight: 1,
      feed: { connected: true },
      lastError: { message: "boom" },
    });
    expect(rec?.feed.lastTweetAt).not.toBeNull();
    expect(rec?.recentTweets).toHaveLength(1);
    expect(rec?.recentTweets[0]).toMatchObject({ id: "1", authorHandle: "alice", outcome: "unmatched" });
    expect(rec?.feed.handles).toEqual(["alice"]);

    await writeControl(dir, 4242, { action: "stop", requestedAt: "now", by: "dashboard", drainTimeoutMs: 10 });
    await hb.tick();
    await hb.tick();
    expect(stops).toHaveLength(1);
    expect(stops[0]?.by).toBe("dashboard");

    await hb.stop();
    expect(await readdir(dir)).toEqual([]);
    await hb.tick();
    expect(await readdir(dir)).toEqual([]);
  });

  it("snapshots settings and rules state", () => {
    const status = new BotStatus(identity, () => new Date("2026-09-19T10:00:00.000Z"));
    status.applySettings(
      {
        version: 1,
        revision: 3,
        updatedAt: null,
        mode: "live",
        pairSource: "namer",
        tickerSource: "company",
        nameSource: "spelled-joke",
        imageSource: "reuse",
        reuseMissPolicy: "skip",
        reuseMinAthMcap: 1,
        reuseImageTimeoutMs: 1,
        liveImageTimeoutMs: 1,
        generateImageTimeoutMs: 1,
        claudeModel: "c",
        imageModel: "i",
      },
      "dry-run",
      { liveRefused: "wallet empty" },
    );
    status.rulesLoaded(5, 33);
    status.rulesRejected(6, "unknown pair");
    const snap = status.snapshot();
    expect(snap.mode).toBe("live");
    expect(snap.effectiveMode).toBe("dry-run");
    expect(snap).toMatchObject({ pairSource: "namer", tickerSource: "company", nameSource: "spelled-joke" });
    expect(snap.settings).toEqual({
      revision: 3,
      appliedAt: "2026-09-19T10:00:00.000Z",
      error: null,
      liveRefused: "wallet empty",
    });
    expect(snap.rules).toMatchObject({ mtimeMs: 6, count: 33, valid: false, error: "unknown pair" });
    expect(snap.heartbeatAt).toBe("2026-09-19T10:00:00.000Z");
    status.launchStarted();
    status.launchFinished();
    status.launchFinished();
    expect(status.snapshot().inFlight).toBe(0);
  });

  it("keeps a post's platform and videos", () => {
    const status = new BotStatus(identity, () => new Date("2026-09-19T10:00:00.000Z"));
    status.tweetSeen(
      tweet("t1", {
        kind: "external",
        platform: "tiktok",
        url: "https://www.tiktok.com/@khaby.lame/video/1",
        videoUrls: ["https://v16m.tiktokcdn.com/1.mp4", "2", "3", "4", "5"],
      }),
    );
    expect(status.snapshot().recentTweets[0]).toMatchObject({
      kind: "external",
      platform: "tiktok",
      videoUrls: ["https://v16m.tiktokcdn.com/1.mp4", "2", "3", "4"],
    });
  });

  it("keeps who wrote a reposted tweet next to the account that reposted it", () => {
    const status = new BotStatus(identity, () => new Date("2026-09-19T10:00:00.000Z"));
    status.tweetSeen(
      tweet("7", {
        kind: "retweet",
        originalAuthor: { handle: "elonmusk", name: "Elon Musk", avatarUrl: "https://pbs.twimg.com/e.jpg" },
      }),
    );
    status.tweetSeen(tweet("8"));
    const [plain, repost] = status.snapshot().recentTweets;
    expect(repost).toMatchObject({
      authorHandle: "alice",
      originalAuthor: {
        handle: "elonmusk",
        name: "Elon Musk",
        avatarUrl: "https://pbs.twimg.com/e.jpg",
        verified: false,
      },
    });
    expect(plain?.originalAuthor).toBeNull();
  });

  it("keeps the newest feed tweets first, with what became of each", () => {
    const status = new BotStatus(identity, () => new Date("2026-09-19T10:00:00.000Z"));
    status.tweetSeen(
      tweet("1", {
        kind: "reply",
        verified: true,
        label: "Crypto trader / KOL",
        followers: 1_905_336,
        joinedAt: "2021-05-05T12:03:43.000Z",
        parent: {
          id: "0",
          url: "https://x.com/bob/status/0",
          authorHandle: "bob",
          authorName: "Bob",
          avatarUrl: "https://pbs.twimg.com/profile_images/2/b.jpg",
          verified: true,
          createdAt: "2026-09-19T09:50:00.000Z",
          text: "",
          mediaUrls: ["https://pbs.twimg.com/media/b1.jpg", "b2", "b3", "b4", "b5"],
          stats: { likes: 34, replies: 5, retweets: 10, views: 1729 },
        },
      }),
    );
    status.tweetSeen(tweet("2"));
    status.tweetOutcome("2", "launching", { rule: "alice" });
    status.tweetOutcome("2", "launched", { detail: "Pink Truck ($PINK)" });
    status.tweetOutcome("1", "skipped", { rule: "replies", detail: "author cooldown" });
    status.tweetOutcome("missing", "failed", { detail: "ignored" });
    const snap = status.snapshot();
    expect(snap.recentTweets.map((t) => t.id)).toEqual(["2", "1"]);
    expect(snap.recentTweets[0]).toMatchObject({
      id: "2",
      rule: "alice",
      outcome: "launched",
      detail: "Pink Truck ($PINK)",
      createdAt: "2026-09-19T09:59:00.000Z",
      receivedAt: "2026-09-19T09:59:01.000Z",
      avatarUrl: "https://pbs.twimg.com/profile_images/1/a.jpg",
      verified: false,
      label: null,
      followers: null,
      joinedAt: null,
    });
    expect(snap.recentTweets[1]).toMatchObject({
      id: "1",
      kind: "reply",
      verified: true,
      label: "Crypto trader / KOL",
      followers: 1_905_336,
      joinedAt: "2021-05-05T12:03:43.000Z",
      rule: "replies",
      outcome: "skipped",
      detail: "author cooldown",
      parent: {
        id: "0",
        url: "https://x.com/bob/status/0",
        authorHandle: "bob",
        authorName: "Bob",
        avatarUrl: "https://pbs.twimg.com/profile_images/2/b.jpg",
        verified: true,
        createdAt: "2026-09-19T09:50:00.000Z",
        stats: { likes: 34, replies: 5, retweets: 10, views: 1729 },
        text: "",
        mediaUrls: ["https://pbs.twimg.com/media/b1.jpg", "b2", "b3", "b4"],
      },
    });
    expect(snap.feed.lastTweetAt).toBe("2026-09-19T10:00:00.000Z");
  });

  it("publishes every author the feed delivered, backlog included, lower-cased, deduplicated and sorted", () => {
    const status = new BotStatus(identity, () => new Date("2026-09-19T10:00:00.000Z"));
    expect(status.snapshot().feed.handles).toEqual([]);
    status.backlogSeen([tweet("1", { authorHandle: "Tesla" }), tweet("2", { authorHandle: "nvidia" })]);
    const afterBacklog = status.snapshot();
    expect(afterBacklog.feed.handles).toEqual(["nvidia", "tesla"]);
    // History is not a tweet the bot acted on: it leaves the recent list alone and does not count as a tweet.
    expect(afterBacklog.recentTweets).toEqual([]);
    expect(afterBacklog.feed.lastTweetAt).toBeNull();
    expect(afterBacklog.feed.lastEventAt).toBe("2026-09-19T10:00:00.000Z");
    status.tweetSeen(tweet("3", { authorHandle: "alice" }));
    status.tweetSeen(tweet("4", { authorHandle: "TESLA" }));
    expect(status.snapshot().feed.handles).toEqual(["alice", "nvidia", "tesla"]);
    // The published list is a copy: the next snapshot is unaffected by what a reader does with it.
    status.snapshot().feed.handles.push("mallory");
    expect(status.snapshot().feed.handles).toEqual(["alice", "nvidia", "tesla"]);
  });

  it("caps the recent list, drops a repeated id, and clips long text", () => {
    const status = new BotStatus(identity);
    for (let i = 0; i < FEED_RECENT_LIMIT + 5; i += 1) status.tweetSeen(tweet(String(i)));
    status.tweetSeen(tweet("3", { text: "x".repeat(2000) }));
    const list = status.snapshot().recentTweets;
    expect(list).toHaveLength(FEED_RECENT_LIMIT);
    expect(list[0]?.id).toBe("3");
    expect(list[0]?.text).toHaveLength(500);
    expect(list.filter((t) => t.id === "3")).toHaveLength(1);
    expect(list.map((t) => t.id)).not.toContain("0");
    expect(list[1]?.id).toBe(String(FEED_RECENT_LIMIT + 4));
  });
});
