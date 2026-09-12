import { EventEmitter } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { io, type Socket } from "socket.io-client";
import type { Logger } from "../logger.js";
import { normalizeTweet } from "./normalize.js";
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

export interface J7FeedEvents {
  tweet: [TweetEvent];
  connected: [];
  disconnected: [string];
  error: [Error];
}

/**
 * socket.io client for the j7tracker live tweet feed.
 * Sends the session JWT every way the server might expect it (auth payload, query, header);
 * the exact handshake is confirmed from captured traffic and can be narrowed later.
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
      path: this.opts.path ?? "/socket.io",
      transports: ["websocket"],
      auth: { token: jwt, session_id: jwt },
      query: { session_id: jwt, token: jwt },
      extraHeaders: { Authorization: `Bearer ${jwt}` },
      reconnection: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 10_000,
      timeout: 10_000,
    });
    this.socket = socket;

    socket.on("connect", () => {
      this.log.info({ id: socket.id, url }, "j7 feed connected");
      this.emit("connected");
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
      const wanted = this.opts.tweetEvents;
      if (wanted && wanted.length > 0 && !wanted.includes(event)) return;
      for (const arg of args) {
        const tweet = normalizeTweet(arg, receivedAt);
        if (tweet) {
          this.log.debug({ event, id: tweet.id, handle: tweet.authorHandle, kind: tweet.kind }, "tweet received");
          this.emit("tweet", tweet);
          return;
        }
      }
      if (!wanted || wanted.length === 0) this.log.trace({ event }, "non-tweet event");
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
