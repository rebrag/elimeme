import { useSyncExternalStore } from "react";
import type { FeedItem, FeedSnapshot, FeedStatus, FeedStreamEvent } from "../../../src/dashboard/types.js";

/** Mirrors the server's cap, so the page never holds more than the server would send it. */
const FEED_LIMIT = 500;
/** The browser retries a dropped stream on its own; a stream it gave up on is reopened after this long. */
const REOPEN_MS = 5000;

export type Streaming = "connecting" | "open" | "reconnecting";

export interface FeedState {
  items: FeedItem[];
  /** The server's socket status; null before the first snapshot. */
  status: FeedStatus | null;
  /** The page's own stream to the server. */
  streaming: Streaming;
  seq: number;
}

/** A change the server pushed after the stream opened: what alerts and pins act on; snapshots never do. */
export type LiveListener = (item: FeedItem) => void;

/**
 * One stream per page: `GET /api/feed/events` opens with the whole snapshot and follows with each change. It
 * stays open while the tab is hidden, so alerts sound from another tab; a lost connection is reopened and its
 * snapshot rebuilds the list, so nothing needs replaying.
 */
class FeedStream {
  private snapshot: FeedState = { items: [], status: null, streaming: "connecting", seq: 0 };
  private readonly listeners = new Set<() => void>();
  private readonly live = new Set<LiveListener>();
  private source: EventSource | null = null;
  private reopen: ReturnType<typeof setTimeout> | undefined;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.open();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.close();
    };
  };

  readonly getSnapshot = (): FeedState => this.snapshot;

  /** Called for every item the server pushes live, in order, whether or not a component is rendering. */
  readonly onLive = (listener: LiveListener): (() => void) => {
    this.live.add(listener);
    return () => {
      this.live.delete(listener);
    };
  };

  private set(patch: Partial<FeedState>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const l of this.listeners) l();
  }

  private open(): void {
    if (this.source) return;
    const source = new EventSource("/api/feed/events");
    this.source = source;
    source.onopen = () => this.set({ streaming: "open" });
    source.onerror = () => {
      // CLOSED means the browser gave up (a 4xx, a server restart mid-handshake); it is reopened by hand.
      if (source.readyState === EventSource.CLOSED) {
        this.close();
        this.set({ streaming: "reconnecting" });
        this.reopen = setTimeout(() => {
          if (this.listeners.size > 0) this.open();
        }, REOPEN_MS);
      } else {
        this.set({ streaming: "reconnecting" });
      }
    };
    source.addEventListener("snapshot", (e) => this.apply(parse(e)));
    source.addEventListener("item", (e) => this.apply(parse(e)));
    source.addEventListener("patch", (e) => this.apply(parse(e)));
    source.addEventListener("status", (e) => this.apply(parse(e)));
  }

  private close(): void {
    if (this.reopen) clearTimeout(this.reopen);
    this.reopen = undefined;
    this.source?.close();
    this.source = null;
  }

  private apply(event: FeedStreamEvent | null): void {
    if (!event) return;
    switch (event.type) {
      case "snapshot": {
        const snapshot: FeedSnapshot = event.snapshot;
        this.set({ items: snapshot.items, status: snapshot.status, seq: event.seq, streaming: "open" });
        return;
      }
      case "item": {
        if (this.snapshot.items.some((i) => i.id === event.item.id)) return;
        this.set({ items: [event.item, ...this.snapshot.items].slice(0, FEED_LIMIT), seq: event.seq });
        for (const l of this.live) l(event.item);
        return;
      }
      case "patch": {
        this.set({
          items: this.snapshot.items.map((i) =>
            i.id === event.id && i.type === "post" ? { ...i, ...event.patch } : i,
          ),
          seq: event.seq,
        });
        return;
      }
      case "status":
        this.set({ status: event.status, seq: event.seq });
        return;
    }
  }
}

function parse(e: Event): FeedStreamEvent | null {
  try {
    return JSON.parse((e as MessageEvent<string>).data) as FeedStreamEvent;
  } catch {
    return null;
  }
}

export const feedStream = new FeedStream();

export function useFeed(): FeedState {
  return useSyncExternalStore(feedStream.subscribe, feedStream.getSnapshot);
}
