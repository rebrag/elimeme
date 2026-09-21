import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

/** What the judge said about the idea: the score decided the launch, the joke explains it. */
const VerdictSchema = z.object({
  score: z.number(),
  joke: z.string(),
  /** The score a launch needed when this was judged. */
  threshold: z.number(),
  /** What in the post justified launching, or "none" for a routine post; absent before the gate existed. */
  hook: z.string().optional(),
});
export type Verdict = z.infer<typeof VerdictSchema>;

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
  /** Absent on launches from before the judge, and on failures that never reached it. */
  verdict: VerdictSchema.optional(),
});
export type LaunchRecord = z.infer<typeof LaunchRecordSchema>;

/** The gmgn.ai coin whose logo a `reuse` rule would have copied. */
const ReuseMatchSchema = z.object({
  chain: z.string(),
  address: z.string(),
  name: z.string(),
  symbol: z.string(),
  logoUrl: z.string(),
  tier: z.enum(["name", "ticker"]),
  athMarketCap: z.number(),
  holders: z.number(),
});

/**
 * A coin idea the judge scored below the bar. Kept apart from launches: nothing was made or sent, so it counts
 * toward no cooldown or cap, but the idea and the reason stay reviewable in the dashboard.
 */
const RefusalRecordSchema = z.object({
  tweetId: z.string(),
  tweetUrl: z.string(),
  handle: z.string(),
  /** The tweet as the judge read it, clipped; X may refuse to serve the post later. */
  text: z.string(),
  ruleId: z.string(),
  pairSymbol: z.string(),
  name: z.string(),
  ticker: z.string(),
  alternates: z.array(z.string()),
  keyword: z.string(),
  imagePrompt: z.string(),
  verdict: VerdictSchema,
  /** The Claude model that judged it, so the credits it spent can be estimated later. */
  model: z.string(),
  /** The mode in force: a refusal happens the same way in both, but the log should say. */
  dryRun: z.boolean(),
  startedAt: z.string(),
  finishedAt: z.string(),
  elapsedMs: z.number(),
  /**
   * On a `reuse` rule, the existing coin whose logo the launch would have copied, or null when the search found
   * none. Absent on rules that draw their own picture, and on refusals from before the lookup.
   */
  reuse: ReuseMatchSchema.nullable().optional(),
});
export type RefusalRecord = z.infer<typeof RefusalRecordSchema>;

export const StateSchema = z.object({
  version: z.literal(1),
  seenTweetIds: z.array(z.string()),
  lastLaunchByHandle: z.record(z.string(), z.string()),
  lastLaunchByRule: z.record(z.string(), z.string()).default({}),
  launches: z.array(LaunchRecordSchema),
  refusals: z.array(RefusalRecordSchema).default([]),
});
export type State = z.infer<typeof StateSchema>;

const MAX_SEEN = 5000;
const MAX_LAUNCHES = 1000;
const MAX_REFUSALS = 300;
/** Longer tweet text is cut in the refusal record; the card clips it anyway. */
const REFUSAL_TEXT_LIMIT = 500;

function emptyState(): State {
  return { version: 1, seenTweetIds: [], lastLaunchByHandle: {}, lastLaunchByRule: {}, launches: [], refusals: [] };
}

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
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
    throw err;
  }
}

export class StateStore {
  private state: State = emptyState();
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

  /** A refusal touches no cooldown: nothing launched, so the author and the rule stay free to fire. */
  recordRefusal(record: RefusalRecord): void {
    this.state.refusals.push({ ...record, text: clipText(record.text) });
    if (this.state.refusals.length > MAX_REFUSALS) {
      this.state.refusals.splice(0, this.state.refusals.length - MAX_REFUSALS);
    }
    this.scheduleWrite();
  }

  get refusals(): readonly RefusalRecord[] {
    return this.state.refusals;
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

function clipText(text: string): string {
  return text.length > REFUSAL_TEXT_LIMIT ? `${text.slice(0, REFUSAL_TEXT_LIMIT - 1)}…` : text;
}
