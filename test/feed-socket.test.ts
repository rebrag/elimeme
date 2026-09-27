import { readFileSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "socket.io";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { J7Feed, type FeedUpdate } from "../src/feed/j7tracker.js";
import type { FeedNotice } from "../src/feed/notices.js";
import type { TweetEvent } from "../src/feed/types.js";

const external = JSON.parse(readFileSync(new URL("./fixtures/j7-external.json", import.meta.url), "utf8")) as Rec[];
const notices = JSON.parse(readFileSync(new URL("./fixtures/j7-notices.json", import.meta.url), "utf8")) as Record<
  string,
  Rec
>;
const xPosts = JSON.parse(readFileSync(new URL("./fixtures/j7-rich.json", import.meta.url), "utf8")) as Rec[];
type Rec = Record<string, unknown>;

const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), trace: vi.fn() } as never;

/**
 * A j7tracker stand-in: a socket.io server that answers `user_connected` with the backlog and then plays a script
 * of events, so the wire path (auth payload, event names, payload shapes) is proven, not just the parsers.
 */
describe("J7Feed over a real socket", () => {
  let http: HttpServer;
  let io: Server;
  let url: string;
  const seen: { token: unknown; announced: unknown }[] = [];

  beforeEach(async () => {
    http = createServer();
    io = new Server(http, { path: "/socket.io/" });
    io.on("connection", (socket) => {
      const token = socket.handshake.auth["token"] as unknown;
      socket.on("user_connected", (announced: unknown) => {
        seen.push({ token, announced });
        socket.emit("initialTweets", [xPosts[0], external[0]]);
        socket.emit("tweet", xPosts[1]);
        socket.emit("tweet", external[0]);
        socket.emit("external_message", external[1]);
        socket.emit("external_message", notices["external_video_instagram"]);
        socket.emit("external_message", notices["external_card_update"]);
        socket.emit("tweet_deleted", notices["tweet_deleted_live"]);
        socket.emit("following_update", notices["following_update"]);
        socket.emit("tweet_update", { ...(xPosts[1] as Rec), text: "edited" });
      });
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    seen.length = 0;
  });

  afterEach(async () => {
    await io.close();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  });

  it("authenticates with the token, takes the backlog, and emits posts, updates and notices in order", async () => {
    const feed = new J7Feed({ url, jwt: "the-jwt" }, log);
    const got: string[] = [];
    let backlog: TweetEvent[] = [];
    const tweets: TweetEvent[] = [];
    const updates: FeedUpdate[] = [];
    const noticed: FeedNotice[] = [];
    feed.on("backlog", (list) => {
      backlog = list;
      got.push("backlog");
    });
    feed.on("tweet", (t) => {
      tweets.push(t);
      got.push(`tweet:${t.platform ?? "x"}`);
    });
    feed.on("update", (u) => {
      updates.push(u);
      got.push(`update:${u.kind}`);
    });
    feed.on("notice", (n) => {
      noticed.push(n);
      got.push(`notice:${n.type}`);
    });
    feed.connect();
    await vi.waitFor(() => expect(got.length).toBeGreaterThanOrEqual(8), { timeout: 5000 });
    feed.disconnect();

    expect(seen).toEqual([{ token: "the-jwt", announced: "the-jwt" }]);
    expect(got).toEqual([
      "backlog",
      "tweet:x",
      "tweet:truth",
      "tweet:instagram",
      "update:video",
      "update:removed",
      "notice:follow",
      "update:replace",
    ]);
    expect(backlog.map((t) => [t.authorHandle, t.platform])).toEqual([
      ["nypost", "x"],
      ["realdonaldtrump", "truth"],
    ]);
    expect(tweets[1]).toMatchObject({
      kind: "external",
      platform: "truth",
      url: "https://truthsocial.com/@realDonaldTrump/posts/115287001234567890",
      mediaUrls: ["https://static.truthsocial.com/media/steel-thumb.jpg"],
    });
    expect(tweets[2]).toMatchObject({ platform: "instagram", authorHandle: "a16z" });
    expect(updates[0]).toEqual({
      kind: "video",
      platform: "instagram",
      videoUrl: "https://scontent.cdninstagram.com/v/reel.mp4",
    });
    expect(updates[1]).toMatchObject({ kind: "removed", id: "2104000000000000010", author: { handle: "az_intel_" } });
    expect(updates[2]).toMatchObject({ kind: "replace", tweet: { id: xPosts[1]?.["id"], text: "edited" } });
    expect(noticed[0]).toMatchObject({ type: "follow", author: { handle: "elonmusk" }, target: { handle: "sama" } });
  });
});
