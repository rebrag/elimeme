/**
 * The API-credit ledger: one JSON line per paid call (Claude or the image model) and one per settled launch, in
 * STATE_DIR/spend.jsonl. Append-only, so the bot and a script running on the same state directory never rewrite
 * each other's lines, and a crash loses at most the line being written.
 */
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { Logger } from "../logger.js";
import type { SpendCall, SpendEntry, SpendOutcome, SpendOutcomeKind } from "../dashboard/types.js";

export function spendFile(dir: string): string {
  return join(dir, "spend.jsonl");
}

/** A call as the metering code reports it; the ledger stamps the time and the source. */
export type SpendCallInput = Omit<SpendCall, "v" | "type" | "at" | "source">;

/** Where metered clients report their calls. Recording never throws and never delays the call it describes. */
export interface SpendSink {
  call(input: SpendCallInput): void;
}

export const NO_SPEND: SpendSink = { call: () => undefined };

export class SpendLedger implements SpendSink {
  private writing: Promise<void> = Promise.resolve();

  constructor(
    readonly file: string,
    /** "bot", or the name of the script making the calls. */
    private readonly source: string,
    private readonly log?: Logger,
  ) {}

  call(input: SpendCallInput): void {
    const entry: SpendCall = { v: 1, type: "call", at: new Date().toISOString(), source: this.source, ...input };
    this.append(entry);
  }

  outcome(tweetId: string, outcome: SpendOutcomeKind, detail: string | null, dryRun: boolean): void {
    const entry: SpendOutcome = {
      v: 1,
      type: "outcome",
      at: new Date().toISOString(),
      tweetId,
      outcome,
      detail,
      dryRun,
    };
    this.append(entry);
  }

  /** Waits for every line handed over so far to reach the disk. */
  async flush(): Promise<void> {
    await this.writing;
  }

  private append(entry: SpendEntry): void {
    const line = `${JSON.stringify(entry)}\n`;
    this.writing = this.writing
      .then(async () => {
        await mkdir(dirname(this.file), { recursive: true });
        await appendFile(this.file, line, "utf8");
      })
      .catch((err: Error) => this.log?.warn({ err: err.message, file: this.file }, "could not record API spend"));
  }
}

const TokensSchema = z.object({
  input: z.number(),
  cacheWrite: z.number(),
  cacheRead: z.number(),
  output: z.number(),
});

const CallSchema = z.object({
  v: z.literal(1),
  type: z.literal("call"),
  at: z.string(),
  source: z.string(),
  provider: z.enum(["anthropic", "openai"]),
  purpose: z.enum(["naming", "image-check", "picture-remix", "picture-fresh", "picture-keyword"]),
  model: z.string(),
  ok: z.boolean(),
  error: z.string().nullable(),
  ms: z.number(),
  tokens: TokensSchema.nullable(),
  usd: z.number().nullable(),
  basis: z.enum(["tokens", "per-image"]).nullable(),
  tag: z.object({ tweetId: z.string(), handle: z.string(), ruleId: z.string(), dryRun: z.boolean() }).nullable(),
});

const OutcomeSchema = z.object({
  v: z.literal(1),
  type: z.literal("outcome"),
  at: z.string(),
  tweetId: z.string(),
  outcome: z.enum(["launched", "skipped", "failed"]),
  detail: z.string().nullable(),
  dryRun: z.boolean(),
});

const EntrySchema = z.discriminatedUnion("type", [CallSchema, OutcomeSchema]);

export interface SpendLog {
  entries: SpendEntry[];
  /** Lines that did not parse (a torn write, a hand edit); they are skipped, not fatal. */
  malformed: number;
}

/** Parses ledger text; a missing trailing newline or a bad line never hides the rest. */
export function parseSpendLog(text: string): SpendLog {
  const entries: SpendEntry[] = [];
  let malformed = 0;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = EntrySchema.safeParse(JSON.parse(trimmed));
      if (parsed.success) entries.push(parsed.data);
      else malformed++;
    } catch {
      malformed++;
    }
  }
  return { entries, malformed };
}

/** Reads the whole ledger; a missing file is an empty ledger. */
export async function readSpendLog(file: string): Promise<SpendLog> {
  try {
    return parseSpendLog(await readFile(file, "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { entries: [], malformed: 0 };
    throw err;
  }
}
