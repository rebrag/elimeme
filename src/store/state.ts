import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { IMAGE_SOURCES, NAME_SOURCES, PAIR_SOURCES, TICKER_SOURCES } from "../config/decisions.js";
import type { LaunchDecisions, LaunchImage } from "../dashboard/types.js";

const BorrowedLogoSchema = z.object({
  chain: z.string(),
  address: z.string().nullable(),
  name: z.string(),
  symbol: z.string(),
  tier: z.enum(["name", "ticker"]),
  /** Absent on records written before the launch took its ticker from the borrowed coin. */
  ticker: z.string().nullable().default(null),
  athMarketCapUsd: z.number(),
  holders: z.number(),
  logoUrl: z.string(),
});

export const LaunchImageSchema = z.object({
  mode: z.enum(["reuse", "cached", "generate", "tweet"]),
  source: z.enum(["tweet", "generated", "remixed", "cached", "fallback", "reused"]),
  reuse: z.object({ queries: z.array(z.string()), borrowed: BorrowedLogoSchema.nullable() }).nullable(),
}) satisfies z.ZodType<LaunchImage>;

export const LaunchDecisionsSchema = z.object({
  pair: z.enum(PAIR_SOURCES),
  ticker: z.enum(TICKER_SOURCES),
  name: z.enum(NAME_SOURCES),
  image: z.enum(IMAGE_SOURCES),
  pairOutcome: z.enum(["rule", "chosen", "fallback"]),
}) satisfies z.ZodType<LaunchDecisions>;

const LaunchRecordSchema = z.object({
  tweetId: z.string(),
  tweetUrl: z.string(),
  handle: z.string(),
  ruleId: z.string(),
  pairSymbol: z.string(),
  name: z.string(),
  ticker: z.string(),
  dryRun: z.boolean(),
  txHash: z.string().nullable(),
  tokenAddress: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string(),
  elapsedMs: z.number(),
  error: z.string().nullable(),
  /** How the picture was chosen; absent on failed launches and on records written before it was kept. */
  image: LaunchImageSchema.optional(),
  /** The versions that decided the coin; absent on failed launches and on records written before it was kept. */
  decisions: LaunchDecisionsSchema.optional(),
});
export type LaunchRecord = z.infer<typeof LaunchRecordSchema>;

export const StateSchema = z.object({
  version: z.literal(1),
  seenTweetIds: z.array(z.string()),
  lastLaunchByHandle: z.record(z.string(), z.string()),
  lastLaunchByRule: z.record(z.string(), z.string()).default({}),
  launches: z.array(LaunchRecordSchema),
});
export type State = z.infer<typeof StateSchema>;

const MAX_SEEN = 5000;
const MAX_LAUNCHES = 1000;

export function stateFile(dir: string): string {
  return join(dir, "state.json");
}

/**
 * Read-only view of the bot's state file for other processes (the dashboard).
 * Never creates the directory or the file; a missing file reads as an empty state, a malformed one throws.
 */
export async function readState(dir: string): Promise<State> {
  try {
    return StateSchema.parse(JSON.parse(await readFile(stateFile(dir), "utf8")));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { version: 1, seenTweetIds: [], lastLaunchByHandle: {}, lastLaunchByRule: {}, launches: [] };
    }
    throw err;
  }
}

export class StateStore {
  private state: State = { version: 1, seenTweetIds: [], lastLaunchByHandle: {}, lastLaunchByRule: {}, launches: [] };
  private seen = new Set<string>();
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly dir: string) {}

  private get file(): string {
    return join(this.dir, "state.json");
  }

  async load(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    try {
      const raw = await readFile(this.file, "utf8");
      this.state = StateSchema.parse(JSON.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    this.seen = new Set(this.state.seenTweetIds);
  }

  hasSeen(tweetId: string): boolean {
    return this.seen.has(tweetId);
  }

  markSeen(tweetId: string): void {
    if (this.seen.has(tweetId)) return;
    this.seen.add(tweetId);
    this.state.seenTweetIds.push(tweetId);
    if (this.state.seenTweetIds.length > MAX_SEEN) {
      const dropped = this.state.seenTweetIds.splice(0, this.state.seenTweetIds.length - MAX_SEEN);
      for (const id of dropped) this.seen.delete(id);
    }
    this.scheduleWrite();
  }

  lastLaunchAt(handle: string): Date | undefined {
    const iso = this.state.lastLaunchByHandle[handle.toLowerCase()];
    return iso ? new Date(iso) : undefined;
  }

  lastRuleLaunchAt(ruleId: string): Date | undefined {
    const iso = this.state.lastLaunchByRule[ruleId];
    return iso ? new Date(iso) : undefined;
  }

  recordLaunch(record: LaunchRecord): void {
    this.state.launches.push(record);
    if (this.state.launches.length > MAX_LAUNCHES) {
      this.state.launches.splice(0, this.state.launches.length - MAX_LAUNCHES);
    }
    if (!record.error) {
      this.state.lastLaunchByHandle[record.handle.toLowerCase()] = record.finishedAt;
      this.state.lastLaunchByRule[record.ruleId] = record.finishedAt;
    }
    this.scheduleWrite();
  }

  get launches(): readonly LaunchRecord[] {
    return this.state.launches;
  }

  /** Replaces the launch log wholesale, for one-off repairs such as backfills; the caller keeps the order. */
  replaceLaunches(launches: LaunchRecord[]): void {
    this.state.launches = launches;
    this.scheduleWrite();
  }

  /** Serialize writes; atomic via temp file + rename. */
  private scheduleWrite(): void {
    this.writing = this.writing.then(() => this.writeNow()).catch(() => undefined);
  }

  private async writeNow(): Promise<void> {
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.state, null, 2), "utf8");
    await rename(tmp, this.file);
  }

  async flush(): Promise<void> {
    await this.writing;
  }
}
