import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FEED_LIMIT, FeedStore } from "../src/dashboard/feed-store.js";
import { FeedService, tweetEventFromPost, type FeedSource } from "../src/dashboard/feed.js";
import type { FeedItem, FeedPost, FeedStreamEvent } from "../src/dashboard/types.js";
import type { J7FeedEvents } from "../src/feed/j7tracker.js";
import type { TweetEvent } from "../src/feed/types.js";
import { followNotice, truthPost } from "./helpers/feed.js";

const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } as never;

function tweet(id: string, over: Partial<TweetEvent> = {}): TweetEvent {
  return {
    id,
    url: `https://x.com/alice/status/${id}`,
    authorHandle: "alice",
    authorName: "Alice",
    avatarUrl: "https://pbs.twimg.com/profile_images/1/a.jpg",
    text: `post ${id}`,
    mediaUrls: [],
    videoUrls: [],
    kind: "original",
    platform: "x",
    createdAt: new Date("2026-09-27T10:00:00.000Z"),
    receivedAt: new Date("2026-09-27T10:00:01.000Z"),
    raw: {},
    ...over,
  };
}

class FakeSource extends EventEmitter<J7FeedEvents> implements FeedSource {
  connected = 0;
  connect(): void {
    this.connected += 1;
  }
  disconnect(): void {
    this.connected -= 1;
  }
}

describe("FeedService", () => {
  let dir: string;
  let store: FeedStore;
  let source: FakeSource;
  let clock: number;
  const events: FeedStreamEvent[] = [];

  function service(jwt: string | null = "jwt") {
    const svc = new FeedService({
      jwt: jwt ?? undefined,
      url: "https://nyc.j7tracker.io",
      store,
      log,
      source: () => source,
      now: () => clock,
    });
    svc.subscribe((e) => events.push(e));
    return svc;
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-feed-"));
    store = new FeedStore(dir, { debounceMs: 5 });
    source = new FakeSource();
    clock = Date.parse("2026-09-27T12:00:00.000Z");
    events.length = 0;
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("stays empty without a token and says so", async () => {
    const svc = service(null);
    await svc.start();
    expect(source.connected).toBe(0);
    expect(svc.snapshot()).toMatchObject({ items: [], status: { connected: false } });
    expect(svc.snapshot().status.error).toContain("J7_JWT");
    expect(events.map((e) => e.type)).toEqual(["status"]);
  });

  it("merges the backlog as history and streams live posts as they come, each once", async () => {
    const svc = service();
    await svc.start();
    expect(source.connected).toBe(1);
    source.emit("connected");
    source.emit("backlog", [
      tweet("1", { createdAt: new Date("2026-09-27T09:00:00.000Z") }),
      tweet("2", { createdAt: new Date("2026-09-27T09:30:00.000Z") }),
    ]);
    const snap = svc.snapshot();
    expect(snap.items.map((i) => i.id)).toEqual(["2", "1"]);
    expect(snap.items[0]).toMatchObject({ type: "post", backlog: true, receivedAt: "2026-09-27T09:30:00.000Z" });
    expect(snap.status).toMatchObject({ connected: true, connectedAt: "2026-09-27T12:00:00.000Z", lastItemAt: null });
    expect(events.map((e) => e.type)).toEqual(["status", "snapshot"]);

    clock += 1000;
    source.emit("tweet", tweet("3", { receivedAt: new Date(clock) }));
    source.emit("tweet", tweet("3"));
    source.emit("tweet", tweet("2"));
    expect(svc.snapshot().items.map((i) => i.id)).toEqual(["3", "2", "1"]);
    expect(svc.snapshot().status.lastItemAt).toBe("2026-09-27T12:00:01.000Z");
    const item = events[2];
    expect(item).toMatchObject({ type: "item", seq: 3, item: { id: "3", backlog: false, deletedAt: null } });
    expect(events).toHaveLength(3);
    // The snapshot is a copy: what a reader does with it changes nothing.
    svc.snapshot().items.length = 0;
    expect(svc.snapshot().items).toHaveLength(3);
  });

  it("keeps at most the limit, newest first", async () => {
    const svc = service();
    await svc.start();
    for (let i = 0; i < FEED_LIMIT + 5; i += 1) source.emit("tweet", tweet(String(i)));
    const ids = svc.snapshot().items.map((i) => i.id);
    expect(ids).toHaveLength(FEED_LIMIT);
    expect(ids[0]).toBe(String(FEED_LIMIT + 4));
    expect(ids).not.toContain("0");
  });

  it("adds notices, and turns a deletion into a struck post plus a notice", async () => {
    const svc = service();
    await svc.start();
    source.emit("tweet", tweet("9", { text: "oops" }));
    source.emit("notice", followNotice);
    source.emit("notice", followNotice);
    expect(svc.snapshot().items.map((i) => i.id)).toEqual([followNotice.id, "9"]);
    clock += 5000;
    source.emit("update", { kind: "removed", id: "9", at: "2026-09-27T12:00:04.000Z", author: null, post: null });
    const items = svc.snapshot().items;
    expect(items.map((i) => i.id)).toEqual(["deleted_9", followNotice.id, "9"]);
    expect(items[2]).toMatchObject({ deletedAt: "2026-09-27T12:00:04.000Z" });
    // Without an author on the event, the notice names the post's author as the feed knew them.
    expect(items[0]).toMatchObject({
      type: "deleted",
      text: "deleted a post",
      author: { handle: "alice", name: "Alice", followers: null },
      post: { id: "9", text: "oops", authorHandle: "alice" },
    });
    expect(events.slice(-2).map((e) => e.type)).toEqual(["patch", "item"]);
    expect(events.at(-2)).toMatchObject({ type: "patch", id: "9", patch: { deletedAt: "2026-09-27T12:00:04.000Z" } });
    // A removal of a post the feed never had, with no author, is nothing to show.
    source.emit("update", { kind: "removed", id: "404", at: "now", author: null, post: null });
    expect(svc.snapshot().items).toHaveLength(3);
  });

  it("lands a late video on the newest post of its platform, a picture by id, and a replacement in place", async () => {
    const svc = service();
    await svc.start();
    const ig = (id: string) =>
      tweet(id, { platform: "instagram", kind: "external", url: `https://instagram.com/p/${id}/` });
    source.emit("tweet", ig("ig1"));
    source.emit("tweet", ig("ig2"));
    source.emit(
      "tweet",
      tweet("yt1", { platform: "youtube", kind: "external", mediaUrls: ["https://i.ytimg.com/a.jpg"] }),
    );
    source.emit("update", { kind: "video", platform: "instagram", videoUrl: "https://cdn.instagram.com/reel.mp4" });
    source.emit("update", { kind: "video", platform: "truth", videoUrl: "https://truth.example/v.mp4" });
    source.emit("update", { kind: "image", id: "yt1", imageUrl: "https://i.ytimg.com/hq.jpg" });
    const byId = (id: string) => svc.snapshot().items.find((i) => i.id === id) as FeedPost;
    expect(byId("ig2").videoUrls).toEqual(["https://cdn.instagram.com/reel.mp4"]);
    expect(byId("ig1").videoUrls).toEqual([]);
    expect(byId("yt1").mediaUrls).toEqual(["https://i.ytimg.com/hq.jpg", "https://i.ytimg.com/a.jpg"]);
    source.emit("update", { kind: "replace", tweet: ig("ig2") });
    source.emit("update", {
      kind: "replace",
      tweet: tweet("ig2", { text: "edited", platform: "instagram", kind: "external" }),
    });
    expect(byId("ig2")).toMatchObject({ text: "edited", receivedAt: "2026-09-27T10:00:01.000Z", backlog: false });
    expect(events.filter((e) => e.type === "patch")).toHaveLength(4);
  });

  it("reports the socket's state", async () => {
    const svc = service();
    await svc.start();
    source.emit("error", new Error("j7tracker auth_error"));
    expect(svc.snapshot().status).toMatchObject({ connected: false, error: "j7tracker auth_error" });
    source.emit("connected");
    expect(svc.snapshot().status).toMatchObject({ connected: true, error: null });
    source.emit("disconnected", "transport close");
    expect(svc.snapshot().status).toMatchObject({ connected: false, error: "disconnected: transport close" });
    await svc.stop();
    expect(source.connected).toBe(0);
  });

  it("keeps the feed on disk, debounced, and restores it before the socket says anything", async () => {
    const svc = service();
    await svc.start();
    source.emit("tweet", tweet("a"));
    source.emit("notice", followNotice);
    await svc.stop();
    const raw = JSON.parse(await readFile(join(dir, "feed.json"), "utf8")) as { version: 1; items: FeedItem[] };
    expect(raw.version).toBe(1);
    expect(raw.items.map((i) => i.id)).toEqual([followNotice.id, "a"]);

    source = new FakeSource();
    const again = service();
    await again.start();
    expect(again.snapshot().items.map((i) => i.id)).toEqual([followNotice.id, "a"]);
    expect(again.post("a")).toMatchObject({ id: "a", text: "post a" });
    expect(again.post(followNotice.id)).toBeUndefined();
    // The backlog only fills what the file lacks.
    source.emit("backlog", [tweet("a"), tweet("b", { createdAt: new Date("2026-09-27T09:00:00.000Z") })]);
    expect(again.snapshot().items.map((i) => i.id)).toEqual([followNotice.id, "a", "b"]);
  });

  it("skips an item on disk it cannot read rather than the whole file", async () => {
    await writeFile(
      join(dir, "feed.json"),
      JSON.stringify({ version: 1, items: [truthPost, { type: "post", id: "broken" }, followNotice] }),
      "utf8",
    );
    const svc = service();
    await svc.start();
    expect(svc.snapshot().items.map((i) => i.id)).toEqual([followNotice.id, truthPost.id]);
  });

  it("hands a stored post back the way the feed delivered it", () => {
    const event = tweetEventFromPost(truthPost);
    expect(event).toMatchObject({
      id: truthPost.id,
      url: truthPost.url,
      authorHandle: "realdonaldtrump",
      kind: "external",
      platform: "truth",
      mediaUrls: truthPost.mediaUrls,
      followers: 10_500_000,
      parent: undefined,
      originalAuthor: undefined,
    });
    expect(event.createdAt.toISOString()).toBe(truthPost.createdAt);
  });
});
