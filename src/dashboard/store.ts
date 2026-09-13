import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Address, Hex } from "viem";
import type { ClaimRecord, TweetView } from "./types.js";

/**
 * The dashboard's own persistence, kept apart from the bot's state.json (which the bot process owns and rewrites).
 * Holds what is expensive or impossible to recompute: transaction receipts (gas paid), the claim history, and the
 * last good ETH price.
 */

const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((v) => v as Address);
const hex = z
  .string()
  .regex(/^0x[0-9a-fA-F]*$/)
  .transform((v) => v as Hex);
const uint = z.string().regex(/^\d+$/);

const ReceiptSchema = z.object({
  gasUsed: uint,
  effectiveGasPrice: uint,
  gasWei: uint,
  status: z.enum(["success", "reverted"]),
  blockNumber: uint,
  cachedAt: z.string(),
});
export type ReceiptRecord = z.infer<typeof ReceiptSchema>;

const ClaimRecordSchema: z.ZodType<ClaimRecord, unknown> = z.object({
  id: z.string(),
  tokenAddress: address,
  txHash: hex.nullable(),
  status: z.enum(["pending", "confirmed", "failed"]),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  expectedFees0: uint,
  expectedFees1: uint,
  currency0: address,
  currency1: address,
  gasWei: uint.nullable(),
  error: z.string().nullable(),
});

const TweetSchema: z.ZodType<TweetView, unknown> = z.object({
  id: z.string(),
  url: z.string(),
  text: z.string(),
  authorName: z.string(),
  authorHandle: z.string(),
  mediaUrls: z.array(z.string()),
  fetchedAt: z.string(),
});

const DashboardStateSchema = z.object({
  version: z.literal(1),
  receipts: z.record(z.string(), ReceiptSchema).default({}),
  claims: z.array(ClaimRecordSchema).default([]),
  ethUsd: z.object({ price: z.number(), fetchedAt: z.string() }).nullable().default(null),
  /** Trigger tweets by id; posts do not change, so they are fetched once. */
  tweets: z.record(z.string(), TweetSchema).default({}),
});
type DashboardState = z.infer<typeof DashboardStateSchema>;

const MAX_CLAIMS = 500;

export class DashboardStore {
  private state: DashboardState = { version: 1, receipts: {}, claims: [], ethUsd: null, tweets: {} };
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly dir: string) {}

  get file(): string {
    return join(this.dir, "dashboard.json");
  }

  async load(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    try {
      this.state = DashboardStateSchema.parse(JSON.parse(await readFile(this.file, "utf8")));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }

  getReceipt(txHash: string): ReceiptRecord | undefined {
    return this.state.receipts[txHash.toLowerCase()];
  }

  putReceipt(txHash: string, receipt: Omit<ReceiptRecord, "cachedAt">): ReceiptRecord {
    const record = { ...receipt, cachedAt: new Date().toISOString() };
    this.state.receipts[txHash.toLowerCase()] = record;
    this.scheduleWrite();
    return record;
  }

  /** Newest first. */
  get claims(): ClaimRecord[] {
    return [...this.state.claims].reverse();
  }

  findClaim(id: string): ClaimRecord | undefined {
    return this.state.claims.find((c) => c.id === id);
  }

  latestClaimFor(token: string): ClaimRecord | undefined {
    const t = token.toLowerCase();
    for (let i = this.state.claims.length - 1; i >= 0; i--) {
      const c = this.state.claims[i];
      if (c && c.tokenAddress.toLowerCase() === t) return c;
    }
    return undefined;
  }

  pendingClaimFor(token: string): ClaimRecord | undefined {
    const latest = this.latestClaimFor(token);
    return latest?.status === "pending" ? latest : undefined;
  }

  upsertClaim(record: ClaimRecord): ClaimRecord {
    const i = this.state.claims.findIndex((c) => c.id === record.id);
    if (i >= 0) this.state.claims[i] = record;
    else this.state.claims.push(record);
    if (this.state.claims.length > MAX_CLAIMS) {
      this.state.claims.splice(0, this.state.claims.length - MAX_CLAIMS);
    }
    this.scheduleWrite();
    return record;
  }

  /** Every gas payment recorded for claims, in wei. */
  get claimGasWei(): bigint {
    return this.state.claims.reduce((sum, c) => sum + (c.gasWei ? BigInt(c.gasWei) : 0n), 0n);
  }

  getTweet(id: string): TweetView | undefined {
    return this.state.tweets[id];
  }

  putTweet(tweet: Omit<TweetView, "fetchedAt">): TweetView {
    const record = { ...tweet, fetchedAt: new Date().toISOString() };
    this.state.tweets[tweet.id] = record;
    this.scheduleWrite();
    return record;
  }

  get ethUsd(): { price: number; fetchedAt: string } | null {
    return this.state.ethUsd;
  }

  setEthUsd(price: number): void {
    this.state.ethUsd = { price, fetchedAt: new Date().toISOString() };
    this.scheduleWrite();
  }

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
