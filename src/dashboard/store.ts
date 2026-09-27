import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Address, Hex } from "viem";
import { FEED_PLATFORMS } from "../feed/platforms.js";
import { TWEET_VIEW_VERSION } from "./tweets.js";
import type {
  AuthorProfile,
  BorrowedLogo,
  ClaimRecord,
  DeployRecord,
  NestedTweetView,
  SwapRecord,
  TweetView,
} from "./types.js";

/** A fetched post as the store keeps it: the author's profile is looked up separately and laid over on read. */
export type StoredTweet = Omit<TweetView, "profile">;
export type ProfileRecord = AuthorProfile & { fetchedAt: string };

/**
 * The dashboard's own persistence, kept apart from the bot's state.json (which the bot process owns and rewrites).
 * Holds what is expensive or impossible to recompute: transaction receipts (gas paid), the claim and swap
 * histories, the last good ETH price, and the wallet's launches read off the chain (with where that scan got to).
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

const SwapRecordSchema: z.ZodType<SwapRecord, unknown> = z.object({
  id: z.string(),
  tokenAddress: address,
  symbol: z.string(),
  decimals: z.number().int(),
  kind: z.enum(["token", "numeraire"]),
  status: z.enum(["pending", "confirmed", "failed"]),
  step: z.enum(["queued", "quoting", "approving", "swapping", "done"]),
  provider: z.enum(["relay", "rialto", "zeroex"]).nullable(),
  /** Records from before tolerances were tracked carry the default. */
  slippageBps: z.number().int().default(100),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  amountIn: uint,
  expectedOutWei: uint.nullable(),
  minOutWei: uint.nullable(),
  receivedWei: uint.nullable(),
  approveTxHash: hex.nullable(),
  txHash: hex.nullable(),
  gasWei: uint.nullable(),
  error: z.string().nullable(),
});

const count = z.number().int().nonnegative().nullable();
const TweetStatsSchema = z.object({ likes: count, replies: count, retweets: count, views: count.default(null) });

/** An author's numbers as last looked up; served for a day, then looked up again. */
const ProfileRecordSchema: z.ZodType<ProfileRecord, unknown> = z.object({
  followers: count,
  joinedAt: z.string().nullable(),
  fetchedAt: z.string(),
});

const NestedTweetSchema: z.ZodType<NestedTweetView, unknown> = z.object({
  id: z.string(),
  url: z.string(),
  text: z.string(),
  authorName: z.string(),
  authorHandle: z.string(),
  avatarUrl: z.string().nullable().default(null),
  verified: z.boolean().default(false),
  mediaUrls: z.array(z.string()).default([]),
  createdAt: z.string().nullable().default(null),
  stats: TweetStatsSchema.nullable().default(null),
});

/** Records written before version 2 default the fields they lack; `TweetService` fetches them once more. */
const TweetSchema: z.ZodType<StoredTweet, unknown> = z.object({
  version: z.number().int().default(1),
  id: z.string(),
  url: z.string(),
  text: z.string(),
  authorName: z.string(),
  authorHandle: z.string(),
  avatarUrl: z.string().nullable().default(null),
  verified: z.boolean().default(false),
  mediaUrls: z.array(z.string()),
  kind: z.enum(["original", "reply", "quote"]).default("original"),
  createdAt: z.string().nullable().default(null),
  stats: TweetStatsSchema.nullable().default(null),
  replyTo: z.object({ handle: z.string(), id: z.string() }).nullable().default(null),
  parent: NestedTweetSchema.nullable().default(null),
  fetchedAt: z.string(),
});

const BorrowedLogoSchema: z.ZodType<BorrowedLogo, unknown> = z.object({
  chain: z.string(),
  address: z.string().nullable(),
  name: z.string(),
  symbol: z.string(),
  tier: z.enum(["name", "ticker"]),
  ticker: z.string().nullable(),
  athMarketCapUsd: z.number(),
  holders: z.number(),
  logoUrl: z.string(),
});

const DeployRecordSchema: z.ZodType<DeployRecord, unknown> = z.object({
  id: z.string(),
  tweetId: z.string(),
  tweetUrl: z.string(),
  /** Records from before other platforms could be deployed from were all X posts. */
  platform: z.enum(FEED_PLATFORMS).default("x"),
  handle: z.string(),
  name: z.string(),
  ticker: z.string(),
  pairSymbol: z.string(),
  numeraire: address,
  image: z.object({
    id: z.string(),
    source: z.enum(["tweet", "parent", "avatar", "upload", "url", "generated", "found"]),
    borrowed: BorrowedLogoSchema.nullable(),
  }),
  website: z.string().nullable(),
  description: z.string(),
  dryRun: z.boolean(),
  status: z.enum(["pending", "confirmed", "failed"]),
  step: z.enum(["queued", "upload-image", "upload-metadata", "prepare", "broadcast", "confirmed", "done"]),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  imageCid: z.string().nullable(),
  metadataCid: z.string().nullable(),
  txHash: hex.nullable(),
  tokenAddress: address.nullable(),
  gasWei: uint.nullable(),
  error: z.string().nullable(),
});

const ChainLaunchSchema = z.object({
  token: address,
  txHash: hex,
  blockNumber: uint,
  launchedAt: z.string(),
  name: z.string(),
  ticker: z.string(),
  numeraire: z.object({ address, symbol: z.string(), name: z.string(), decimals: z.number().int() }),
});
export type ChainLaunch = z.infer<typeof ChainLaunchSchema>;

/** The wallet's launches as read off the chain, and the last block the scan covered, so it resumes from there. */
const ChainLaunchLogSchema = z.object({
  /** The launching wallet the scan filtered on; a log kept for another wallet is started over. */
  creator: address,
  scannedTo: uint,
  launches: z.array(ChainLaunchSchema),
});
export type ChainLaunchLog = z.infer<typeof ChainLaunchLogSchema>;

/**
 * Loose on purpose: a build that predates a field must carry it through untouched rather than drop it on its next
 * write, since more than one checkout (worktrees, an older dashboard left running) can share this file.
 */
const DashboardStateSchema = z
  .object({
    version: z.literal(1),
    receipts: z.record(z.string(), ReceiptSchema).default({}),
    claims: z.array(ClaimRecordSchema).default([]),
    swaps: z.array(SwapRecordSchema).default([]),
    ethUsd: z.object({ price: z.number(), fetchedAt: z.string() }).nullable().default(null),
    /** Trigger tweets by id; posts do not change, so they are fetched once. */
    tweets: z.record(z.string(), TweetSchema).default({}),
    chainLaunches: ChainLaunchLogSchema.nullable().default(null),
    /** Coins launched by hand from the dashboard, oldest first. */
    deploys: z.array(DeployRecordSchema).default([]),
    /** Authors' followers and join dates by handle, each a day old at most before it is looked up again. */
    profiles: z.record(z.string(), ProfileRecordSchema).default({}),
  })
  .loose();
type DashboardState = z.infer<typeof DashboardStateSchema>;

const MAX_CLAIMS = 500;
const MAX_SWAPS = 500;
const MAX_DEPLOYS = 200;
const MAX_PROFILES = 2000;

export class DashboardStore {
  private state: DashboardState = {
    version: 1,
    receipts: {},
    claims: [],
    swaps: [],
    ethUsd: null,
    tweets: {},
    chainLaunches: null,
    deploys: [],
    profiles: {},
  };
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

  /** Newest first. */
  get swaps(): SwapRecord[] {
    return [...this.state.swaps].reverse();
  }

  findSwap(id: string): SwapRecord | undefined {
    return this.state.swaps.find((s) => s.id === id);
  }

  pendingSwapFor(token: string): SwapRecord | undefined {
    const t = token.toLowerCase();
    return this.state.swaps.find((s) => s.status === "pending" && s.tokenAddress.toLowerCase() === t);
  }

  upsertSwap(record: SwapRecord): SwapRecord {
    const i = this.state.swaps.findIndex((s) => s.id === record.id);
    if (i >= 0) this.state.swaps[i] = record;
    else this.state.swaps.push(record);
    if (this.state.swaps.length > MAX_SWAPS) {
      this.state.swaps.splice(0, this.state.swaps.length - MAX_SWAPS);
    }
    this.scheduleWrite();
    return record;
  }

  /** ETH every confirmed sale paid out, in wei; a sale whose payout could not be measured counts its quote. */
  get swapReceivedWei(): bigint {
    return this.state.swaps.reduce((sum, s) => {
      if (s.status !== "confirmed") return sum;
      const wei = s.receivedWei ?? s.expectedOutWei;
      return sum + (wei ? BigInt(wei) : 0n);
    }, 0n);
  }

  /** Every gas payment recorded for swaps (approvals included), in wei. */
  get swapGasWei(): bigint {
    return this.state.swaps.reduce((sum, s) => sum + (s.gasWei ? BigInt(s.gasWei) : 0n), 0n);
  }

  /** Newest first. */
  get deploys(): DeployRecord[] {
    return [...this.state.deploys].reverse();
  }

  findDeploy(id: string): DeployRecord | undefined {
    return this.state.deploys.find((d) => d.id === id);
  }

  pendingDeployFor(ticker: string): DeployRecord | undefined {
    return this.state.deploys.find((d) => d.status === "pending" && d.ticker === ticker);
  }

  upsertDeploy(record: DeployRecord): DeployRecord {
    const i = this.state.deploys.findIndex((d) => d.id === record.id);
    if (i >= 0) this.state.deploys[i] = record;
    else this.state.deploys.push(record);
    if (this.state.deploys.length > MAX_DEPLOYS) {
      this.state.deploys.splice(0, this.state.deploys.length - MAX_DEPLOYS);
    }
    this.scheduleWrite();
    return record;
  }

  getTweet(id: string): StoredTweet | undefined {
    return this.state.tweets[id];
  }

  putTweet(tweet: Omit<StoredTweet, "fetchedAt" | "version">): StoredTweet {
    const record = { ...tweet, version: TWEET_VIEW_VERSION, fetchedAt: new Date().toISOString() };
    this.state.tweets[tweet.id] = record;
    this.scheduleWrite();
    return record;
  }

  getProfile(handle: string): ProfileRecord | undefined {
    return this.state.profiles[handle];
  }

  /** Keeps the newest profiles only: the oldest lookups make room once the map is full. */
  putProfile(handle: string, profile: AuthorProfile, fetchedAt: string): ProfileRecord {
    const record: ProfileRecord = { followers: profile.followers, joinedAt: profile.joinedAt, fetchedAt };
    this.state.profiles[handle] = record;
    const handles = Object.keys(this.state.profiles);
    if (handles.length > MAX_PROFILES) {
      handles
        .sort((a, b) => Date.parse(this.state.profiles[a]!.fetchedAt) - Date.parse(this.state.profiles[b]!.fetchedAt))
        .slice(0, handles.length - MAX_PROFILES)
        .forEach((h) => delete this.state.profiles[h]);
    }
    this.scheduleWrite();
    return record;
  }

  get chainLaunches(): ChainLaunchLog | null {
    return this.state.chainLaunches;
  }

  setChainLaunches(log: ChainLaunchLog): void {
    this.state.chainLaunches = log;
    this.scheduleWrite();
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
