import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { FeedTweetSchema } from "../runtime/registry.js";
import type { FeedItem } from "./types.js";

/** How many items the feed keeps, in memory and on disk. */
export const FEED_LIMIT = 500;
/** Posts arrive in bursts; the file is rewritten at most this often. */
const DEBOUNCE_MS = 2000;

const nullableString = z.string().nullable().default(null);

const AccountSchema = z
  .object({
    handle: z.string(),
    name: z.string().default(""),
    avatarUrl: nullableString,
    verified: z.boolean().default(false),
    followers: z.number().int().nonnegative().nullable().default(null),
    bio: nullableString,
  })
  .loose();

const NoticePostSchema = z
  .object({
    id: z.string(),
    url: z.string().default(""),
    text: z.string().default(""),
    mediaUrls: z.array(z.string()).default([]),
    authorHandle: z.string().default(""),
    authorName: z.string().default(""),
  })
  .loose();

const PostSchema = FeedTweetSchema.omit({ rule: true, outcome: true, detail: true }).extend({
  type: z.literal("post"),
  backlog: z.boolean().default(false),
  deletedAt: nullableString,
});

const NoticeSchema = z
  .object({
    type: z.enum(["deleted", "profile", "pinned", "follow", "unfollow"]),
    id: z.string(),
    at: z.string(),
    receivedAt: z.string(),
    author: AccountSchema,
    text: z.string().default(""),
    changes: z.array(z.string()).default([]),
    target: AccountSchema.nullable().default(null),
    before: AccountSchema.nullable().default(null),
    post: NoticePostSchema.nullable().default(null),
  })
  .loose();

/** An item a newer build wrote in a shape this one cannot read is dropped on its own, never the whole file. */
const FeedFileSchema = z
  .object({
    version: z.literal(1),
    items: z.array(z.union([PostSchema, NoticeSchema]).nullable().catch(null)).default([]),
  })
  .loose();

/**
 * The dashboard's feed on disk: `STATE_DIR/feed.json`, the newest items first, so a restart shows the last few
 * hundred at once and the socket's backlog only fills the gaps. Kept apart from dashboard.json, which is rewritten
 * whole on every change and must not carry a feed that moves several times a second.
 */
export class FeedStore {
  private pending: FeedItem[] | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private writing: Promise<void> = Promise.resolve();
  private readonly debounceMs: number;

  constructor(
    private readonly dir: string,
    opts: { debounceMs?: number } = {},
  ) {
    this.debounceMs = opts.debounceMs ?? DEBOUNCE_MS;
  }

  get file(): string {
    return join(this.dir, "feed.json");
  }

  /** What was kept; an absent or unreadable file is an empty feed. */
  async load(): Promise<FeedItem[]> {
    let raw: string;
    try {
      raw = await readFile(this.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const parsed = FeedFileSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return [];
    const items: FeedItem[] = [];
    for (const item of parsed.data.items) if (item !== null) items.push(item);
    return items.slice(0, FEED_LIMIT);
  }

  /** Remembers the list to write; the write happens after the debounce, with whatever list was given last. */
  save(items: readonly FeedItem[]): void {
    this.pending = items.slice(0, FEED_LIMIT);
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.schedule();
    }, this.debounceMs);
  }

  /** Writes what is pending now, and waits for it. */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.schedule();
    await this.writing;
  }

  private schedule(): void {
    const items = this.pending;
    if (!items) return;
    this.pending = null;
    this.writing = this.writing.then(() => this.writeNow(items)).catch(() => undefined);
  }

  private async writeNow(items: FeedItem[]): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ version: 1, items }), "utf8");
    await rename(tmp, this.file);
  }
}
