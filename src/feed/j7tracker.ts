import { EventEmitter } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { io, type Socket } from "socket.io-client";
import type { Logger } from "../logger.js";
import { isRec, normalizeTweet, str } from "./normalize.js";
import { isNoticeEvent, normalizeDeletion, normalizeNotice, type Deletion, type FeedNotice } from "./notices.js";
import type { TweetEvent } from "./types.js";

export interface J7FeedOptions {
  url: string;
  jwt: string;
  /** socket.io path; default "/socket.io". */
  path?: string | undefined;
  /** Event names that carry tweets. Empty = auto-detect any event whose payload normalizes to a tweet. */
  tweetEvents?: string[] | undefined;
  /** Directory to dump raw events for schema discovery; undefined disables. */
  captureDir?: string | undefined;
  captureLimit?: number | undefined;
}

/**
 * A change to a post already delivered: a video that arrived after an Instagram, Truth Social or TikTok post (it
 * belongs to the newest post of that platform), a YouTube thumbnail by id, a removal (tweet_deleted, or YouTube's
 * own deletion), or a whole replacement (tweet_update).
 */
export type FeedUpdate =
  | { kind: "video"; platform: "instagram" | "truth" | "tiktok"; videoUrl: string }
  | { kind: "image"; id: string; imageUrl: string }
  | ({ kind: "removed" } & Deletion)
  | { kind: "replace"; tweet: TweetEvent };

export interface J7FeedEvents {
  tweet: [TweetEvent];
  /** Tweets delivered as history right after connect (initialTweets). Never launch on these. */
  backlog: [TweetEvent[]];
  /** A tracked account changed its profile, pinned a post, followed or unfollowed someone. */
  notice: [FeedNotice];
  /** A post already delivered changed or went away. */
  update: [FeedUpdate];
  connected: [];
  disconnected: [string];
  error: [Error];
}

/**
 * Default live event names: the j7tracker app listens on "tweet" for new posts, and treats an "external_message"
 * without one of the update types as a new post from another platform.
 */
export const DEFAULT_TWEET_EVENTS = ["tweet", "external_message"];
const BACKLOG_EVENT = "initialTweets";
const EXTERNAL_EVENT = "external_message";
const DELETED_EVENT = "tweet_deleted";
const REPLACED_EVENT = "tweet_update";

/** What an external_message means when its `type` is one of these; anything else is a post. */
function externalUpdate(payload: unknown): FeedUpdate | "ignore" | undefined {
  if (!isRec(payload)) return undefined;
  const type = str(payload["type"])?.toUpperCase();
  const id = str(payload["id"]);
  switch (type) {
    case "INSTAGRAM_VIDEO_UPDATE":
    case "TRUTHSOCIAL_VIDEO_UPDATE":
    case "TIKTOK_VIDEO_UPDATE": {
      const videoUrl = str(payload["videoUrl"]);
      if (!videoUrl) return "ignore";
      const platform = type.startsWith("INSTAGRAM") ? "instagram" : type.startsWith("TRUTH") ? "truth" : "tiktok";
      return { kind: "video", platform, videoUrl };
    }
    case "YOUTUBE_IMAGE_UPDATE": {
      const imageUrl = str(payload["imageUrl"]);
      return id && imageUrl ? { kind: "image", id, imageUrl } : "ignore";
    }
    case "YOUTUBE_DELETION":
      return id ? { kind: "removed", id, at: new Date().toISOString(), author: null, post: null } : "ignore";
    case "CARD_UPDATE":
      return "ignore";
    default:
      return undefined;
  }
}

/**
 * socket.io client for the j7tracker live tweet feed, mirroring the web app:
 * websocket-only to the regional host (nyc by default), the session JWT in the auth payload,
 * then `user_connected` emitted with the token right after connect.
 */
export class J7Feed extends EventEmitter<J7FeedEvents> {
  private socket: Socket | undefined;
  private captured = 0;

  constructor(
    private readonly opts: J7FeedOptions,
    private readonly log: Logger,
  ) {
    super();
  }

  get connected(): boolean {
    return this.socket?.connected ?? false;
  }

  connect(): void {
    const { url, jwt } = this.opts;
    const socket = io(url, {
      path: this.opts.path ?? "/socket.io/",
      transports: ["websocket"],
      upgrade: false,
      auth: { token: jwt },
      reconnection: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 10_000,
      timeout: 8_000,
    });
    this.socket = socket;

    socket.on("connect", () => {
      this.log.info({ id: socket.id, url }, "j7 feed connected");
      socket.emit("user_connected", jwt);
      this.emit("connected");
    });
    socket.on("auth_error", (payload: unknown) => {
      this.log.error({ payload }, "j7 feed auth_error: the JWT was rejected; log in again and update J7_JWT");
      this.emit("error", new Error("j7tracker auth_error"));
    });
    socket.on("disconnect", (reason) => {
      this.log.warn({ reason }, "j7 feed disconnected");
      this.emit("disconnected", reason);
    });
    socket.on("connect_error", (err) => {
      this.log.error({ err: err.message }, "j7 feed connect error");
      this.emit("error", err);
    });
    socket.onAny((event: string, ...args: unknown[]) => {
      const receivedAt = new Date();
      void this.capture(event, args);
      if (event === BACKLOG_EVENT) {
        const list = Array.isArray(args[0]) ? (args[0] as unknown[]) : [];
        const tweets = list.map((t) => normalizeTweet(t, receivedAt)).filter((t): t is TweetEvent => t !== undefined);
        this.log.info({ count: tweets.length }, "j7 backlog received (not launchable)");
        this.emit("backlog", tweets);
        return;
      }
      if (event === EXTERNAL_EVENT) {
        const update = externalUpdate(args[0]);
        if (update === "ignore") return;
        if (update) {
          this.log.debug({ update: update.kind }, "external update received");
          this.emit("update", update);
          return;
        }
      }
      if (event === DELETED_EVENT) {
        const deletion = normalizeDeletion(args[0], receivedAt);
        if (deletion) this.emit("update", { kind: "removed", ...deletion });
        else this.log.warn({ event }, "tweet_deleted without an id");
        return;
      }
      if (event === REPLACED_EVENT) {
        const tweet = normalizeTweet(args[0], receivedAt);
        if (tweet) this.emit("update", { kind: "replace", tweet });
        return;
      }
      if (isNoticeEvent(event)) {
        const notice = normalizeNotice(event, args[0], receivedAt);
        if (notice) this.emit("notice", notice);
        else this.log.warn({ event }, "notice event did not normalize; capture it and extend notices.ts");
        return;
      }
      const wanted = this.opts.tweetEvents ?? DEFAULT_TWEET_EVENTS;
      if (wanted.length > 0 && !wanted.includes(event)) {
        this.log.trace({ event }, "ignored event");
        return;
      }
      for (const arg of args) {
        const tweet = normalizeTweet(arg, receivedAt);
        if (tweet) {
          this.log.debug({ event, id: tweet.id, handle: tweet.authorHandle, kind: tweet.kind }, "tweet received");
          this.emit("tweet", tweet);
          return;
        }
      }
      this.log.warn({ event }, "tweet event did not normalize; capture it and extend normalize.ts");
    });
  }

  disconnect(): void {
    this.socket?.disconnect();
    this.socket = undefined;
  }

  private async capture(event: string, args: unknown[]): Promise<void> {
    const dir = this.opts.captureDir;
    if (!dir || this.captured >= (this.opts.captureLimit ?? 50)) return;
    this.captured += 1;
    try {
      await mkdir(dir, { recursive: true });
      const file = join(dir, `${Date.now()}-${this.captured}-${event.replace(/[^a-z0-9_-]/gi, "_")}.json`);
      await writeFile(file, JSON.stringify({ event, args }, null, 2), "utf8");
    } catch (err) {
      this.log.warn({ err: (err as Error).message }, "capture write failed");
    }
  }
}
