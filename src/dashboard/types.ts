/**
 * Wire types shared by the dashboard API server and the React app.
 * Type-only module: the web bundle imports it with `import type`, so nothing here may have a runtime footprint.
 * Bigints travel as decimal strings; USD values are numbers, null when a price source was unavailable.
 */
import type { Address, Hex } from "viem";
import type { TweetKind } from "../feed/types.js";

export type { TweetKind };

export type ClaimStatus = "pending" | "confirmed" | "failed";

export interface ClaimRecord {
  id: string;
  tokenAddress: Address;
  txHash: Hex | null;
  status: ClaimStatus;
  startedAt: string;
  finishedAt: string | null;
  /** Amounts the claim simulation predicted, in currency0 / currency1 raw units. */
  expectedFees0: string;
  expectedFees1: string;
  currency0: Address;
  currency1: Address;
  gasWei: string | null;
  error: string | null;
}

export type SwapStatus = "pending" | "confirmed" | "failed";
export type SwapProvider = "relay" | "rialto" | "zeroex";
/** Where a pending swap is in its lifecycle; the UI turns it into copy. */
export type SwapStep = "queued" | "quoting" | "approving" | "swapping" | "done";

/** One sale of a held asset for ETH, sent from the hot wallet through long.xyz's quote router. */
export interface SwapRecord {
  id: string;
  tokenAddress: Address;
  symbol: string;
  decimals: number;
  /** A coin the bot launched, or a stock token it launched against. */
  kind: "token" | "numeraire";
  status: SwapStatus;
  step: SwapStep;
  provider: SwapProvider | null;
  /** Tolerance the sale went through with; widened from the request when the router quoted more than the pool pays. */
  slippageBps: number;
  startedAt: string;
  finishedAt: string | null;
  /** Raw units of the sold asset. */
  amountIn: string;
  /** ETH the quote promised, in wei; null until the quote arrives. */
  expectedOutWei: string | null;
  minOutWei: string | null;
  /** ETH that actually landed, in wei, measured from the wallet balance around the swap block; null when unknown. */
  receivedWei: string | null;
  approveTxHash: Hex | null;
  /** The swap transaction itself. */
  txHash: Hex | null;
  /** Gas for the approval plus the swap. */
  gasWei: string | null;
  error: string | null;
}

/** A live quote for selling one held asset for ETH; nothing is sent. */
export interface SwapQuoteView {
  tokenAddress: Address;
  symbol: string;
  decimals: number;
  kind: "token" | "numeraire";
  amountIn: string;
  amountOutWei: string;
  minOutWei: string;
  provider: SwapProvider;
  slippageBps: number;
  priceImpactPct: number | null;
  /** Whether the router needs an ERC-20 approval first (two transactions instead of one). */
  needsApproval: boolean;
  quotedAt: string;
}

export interface SwapRequest {
  token: string;
  /** Raw units to sell; the whole wallet balance when omitted. */
  amount?: string;
  /** 100 == 1%; the dashboard default applies when omitted. */
  slippageBps?: number;
}

export interface FeesView {
  available: boolean;
  claimedUsd: number | null;
  unclaimedUsd: number | null;
  /** Raw amounts in pool currency order (currency0 is the lower address of token and numeraire). */
  claimed0: string;
  claimed1: string;
  unclaimed0: string;
  unclaimed1: string;
  /** The same amounts resolved to "the launched token" and "the numeraire stock token". */
  claimedToken: string;
  claimedNumeraire: string;
  unclaimedToken: string;
  unclaimedNumeraire: string;
  fetchedAt: string;
}

export interface MarketView {
  /** long.xyz asset status, e.g. "stall", "active". */
  status: string | null;
  /** Which pool is live: "auction" before graduation, "graduation" after. */
  pool: string | null;
  priceUsd: number | null;
  marketCapUsd: number | null;
  fdvUsd: number | null;
  volume24hUsd: number | null;
  /** Fractional change, 0.05 == +5%. */
  priceChange24h: number | null;
  poolId: Hex | null;
}

export interface HoldingsView {
  tokenBalance: string;
  tokenUsd: number | null;
  numeraireBalance: string;
  numeraireUsd: number | null;
}

/** What a tweet preview needs: the fields the feed and X's public embed endpoint both provide. */
export interface TweetContent {
  id: string;
  url: string;
  text: string;
  authorName: string;
  /** Handle without the @, lower-cased. */
  authorHandle: string;
  /** Profile picture; null when the source did not carry one. */
  avatarUrl: string | null;
  mediaUrls: string[];
}

/** The post that triggered a launch, as X's public embed endpoint describes it. */
export interface TweetView extends TweetContent {
  /** When it was posted; null when the embed payload did not say. */
  createdAt: string | null;
  fetchedAt: string;
}

/** The judge's verdict on a coin idea: the score decided whether it launched, the joke says why. */
export interface VerdictView {
  /** 1 to 10, how funny the ticker is with zero context. */
  score: number;
  /** What the pun is and why it works, or why the best candidate fell short. */
  joke: string;
  /** The score a launch needed at the time. */
  threshold: number;
  /** What in the post justified launching now, "none" for a routine post, null for verdicts from before the gate. */
  hook: string | null;
}

/** Where the dashboard learned of a launch: the bot's own log, or the chain (launched from this wallet elsewhere). */
export type LaunchOrigin = "bot" | "chain";

export interface TokenView {
  address: Address;
  ticker: string;
  name: string;
  /** Dashboard-relative URL of the logo, served through the image proxy so the browser never meets Cloudflare. */
  imageUrl: string;
  pair: { symbol: string; name: string; address: Address; decimals: number };
  /** `tweet` is null for a launch with no trigger tweet on record (see `launch.origin`). */
  links: { tweet: string | null; long: string; explorer: string; x: string | null };
  launch: {
    txHash: Hex | null;
    startedAt: string;
    /** The trigger tweet's author; empty for a launch with no trigger tweet on record. */
    handle: string;
    gasWei: string | null;
    /**
     * `bot`: the bot launched it and logged it. `chain`: launched from this wallet by something else (j7tracker,
     * the long.xyz app) and found on chain; its tweet is the one the token's metadata links to, if any.
     */
    origin: LaunchOrigin;
  };
  market: MarketView | null;
  fees: FeesView | null;
  holdings: HoldingsView;
  /** The trigger tweet's content; null when X would not serve it (deleted, protected, lookup failed). */
  tweet: TweetView | null;
  /** Latest claim for this token, if any. */
  claim: ClaimRecord | null;
  /** What the judge scored it; null for launches from before the judge. */
  verdict: VerdictView | null;
  /** Per-source failures; the card still renders with the fields that loaded. */
  errors: string[];
}

/** The existing gmgn.ai coin whose logo a refused idea on a `reuse` rule would have copied. */
export interface ReusedLogoView {
  /** The dashboard route that serves the logo. */
  imageUrl: string;
  chain: string;
  name: string;
  symbol: string;
  /** Whether it was the same-named coin or only one sharing the ticker's word. */
  tier: "name" | "ticker";
  athMarketCap: number;
  holders: number;
}

/**
 * A coin idea the judge scored below the bar. No token exists: nothing was drawn, uploaded or sent, so the only
 * credits spent were the naming call. Listed under "Not funny enough" so the scoring can be reviewed.
 */
export interface RefusedIdeaView {
  /** Tweet id plus rule id: a tweet is judged at most once per rule. */
  id: string;
  ticker: string;
  name: string;
  alternates: string[];
  keyword: string;
  imagePrompt: string;
  pair: { symbol: string; name: string };
  launch: { startedAt: string; handle: string; rule: string; dryRun: boolean; elapsedMs: number };
  verdict: VerdictView;
  /** The Claude model that judged it, for the credits estimate. */
  model: string;
  links: { tweet: string };
  /** The trigger tweet: from X when it serves it, else rebuilt from the text the judge read. */
  tweet: TweetView | null;
  /**
   * On a `reuse` rule, the coin whose logo the launch would have copied, or null when gmgn had none. Absent when
   * the rule draws its own picture (the `imagePrompt` is then all there is to show).
   */
  reuse?: ReusedLogoView | null;
}

export interface NumeraireHolding {
  symbol: string;
  address: Address;
  decimals: number;
  balance: string;
  usd: number | null;
}

export interface Summary {
  wallet: Address;
  ethBalanceWei: string;
  ethUsd: number | null;
  ethBalanceUsd: number | null;
  claimedUsd: number;
  unclaimedUsd: number;
  holdingsUsd: number | null;
  numeraires: NumeraireHolding[];
  gasWeiLaunches: string;
  gasWeiClaims: string;
  gasWeiSwaps: string;
  gasUsd: number | null;
  /** ETH that conversions of holdings paid out, and its value at today's price. */
  soldWei: string;
  soldUsd: number | null;
  /** unclaimed + holdings + sold - gas (claimed fees sit in holdings until sold); null when a needed price was unavailable. */
  netUsd: number | null;
  tokenCount: number;
  failedLaunches: number;
  generatedAt: string;
  /** Tokens whose long.xyz figures are being fetched right now; their cards fill in on a later poll. */
  refreshing: number;
  /** How the dashboard stands with long.xyz's rate limit: challenges seen since start, and any hold in force. */
  pacing: { challenges: number; holdUntil: string | null };
}

export interface Portfolio {
  summary: Summary;
  tokens: TokenView[];
  /** Ideas the judge refused, newest first. */
  refused: RefusedIdeaView[];
}

export interface HealthView {
  ok: true;
  wallet: Address;
  chainId: number;
  staticServed: boolean;
}

export interface ApiError {
  error: string;
  code?: string;
  claim?: ClaimRecord;
  swap?: SwapRecord;
  /** Last lines of the bot log when a start failed. */
  logTail?: string[];
}

// ---- Bot control: settings, instance registry, rules editing ----

/**
 * What the bot does with a matching tweet. "live" only sends transactions when the process was started with
 * LIVE=true; "dry-run" runs the whole pipeline but never sends; "paused" ignores matches altogether.
 */
export type BotMode = "live" | "dry-run" | "paused";
/** Global image policy: "rules" keeps each rule's own `image` mode, anything else overrides every rule. */
export type ImageSource = "rules" | "reuse" | "cached" | "generate" | "tweet";
/** What happens when the gmgn.ai search finds no proven coin: skip the launch, or fall through to the rule's fallbacks. */
export type ReuseMissPolicy = "skip" | "fallback";

/** The editable part of settings.json; env values seed it when the file is missing. */
export interface SettingsSeeds {
  mode: BotMode;
  imageSource: ImageSource;
  reuseMissPolicy: ReuseMissPolicy;
  /** Minimum all-time-high market cap (USD) an existing gmgn coin needs before its logo is copied. */
  reuseMinAthMcap: number;
  reuseImageTimeoutMs: number;
  liveImageTimeoutMs: number;
  generateImageTimeoutMs: number;
  claudeModel: string;
  imageModel: string;
}

export interface Settings extends SettingsSeeds {
  version: 1;
  /** Bumped on every write; the bot reports the revision it applied, the dashboard refuses stale writes. */
  revision: number;
  updatedAt: string | null;
}

/** Which build a process runs; every field but packageVersion is null when git is unavailable. */
export interface VersionInfo {
  sha: string | null;
  shortSha: string | null;
  /** null on a detached HEAD, which is what Claude Code worktrees check out. */
  branch: string | null;
  dirty: boolean | null;
  /** Directory name of the linked git worktree, null in the main checkout. */
  worktree: string | null;
  packageVersion: string;
}

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

export type InstancePhase = "starting" | "running" | "stopping";

/**
 * What the bot did with a tweet it picked up from the feed. "unmatched" is where every tweet starts; a matching
 * rule moves it through "launching" to "launched" or "failed", unless the mode or the guard stopped it first, or
 * the judge scored the idea below the bar ("refused").
 */
export type FeedOutcome = "unmatched" | "paused" | "skipped" | "refused" | "launching" | "launched" | "failed";

/** One tweet the feed delivered, with what the bot made of it; the newest first in the registry record. */
export interface FeedTweet extends TweetContent {
  kind: TweetKind;
  /** When it was posted, and when the feed delivered it. */
  createdAt: string;
  receivedAt: string;
  /** The post a reply answers or a quote wraps; text is usually empty (the feed only names the author). */
  parent: { url: string; authorHandle: string; authorName: string; text: string } | null;
  /** Id of the rule that matched, or null when none did. */
  rule: string | null;
  outcome: FeedOutcome;
  /** Why it was skipped, what launched (name and ticker), or the launch error. */
  detail: string | null;
}

/** One running bot, as it describes itself in the machine-wide registry every second. */
export interface InstanceRecord {
  version: 1;
  instanceId: string;
  /** Set by the dashboard that spawned it, so a start can be matched to its process. */
  launchId: string | null;
  pid: number;
  startedAt: string;
  heartbeatAt: string;
  phase: InstancePhase;
  cwd: string;
  stateDir: string;
  rulesFile: string;
  cacheDir: string;
  logFile: string | null;
  wallet: string;
  /** LIVE from the environment: whether this process may ever send a transaction. */
  envLive: boolean;
  /** Requested mode from settings.json and the mode actually in force (live needs envLive plus passing checks). */
  mode: BotMode;
  effectiveMode: BotMode;
  imageSource: ImageSource;
  reuseMissPolicy: ReuseMissPolicy;
  settings: {
    revision: number;
    appliedAt: string | null;
    /** The last settings.json could not be read; the previous settings stay in force. */
    error: string | null;
    /** Why the bot stayed in dry-run after live was requested. */
    liveRefused: string | null;
  };
  rules: {
    file: string;
    mtimeMs: number | null;
    count: number;
    valid: boolean;
    error: string | null;
    loadedAt: string | null;
  };
  feed: {
    connected: boolean;
    connectedAt: string | null;
    lastEventAt: string | null;
    lastTweetAt: string | null;
    /**
     * Author handles the feed has delivered since the bot started, backlog and live posts alike, lower-cased and
     * sorted. j7tracker only carries the accounts it watches, so a rule whose handle is missing here cannot fire
     * until that account is added to the watched accounts in the j7tracker UI. Resets with the process.
     */
    handles: string[];
    /**
     * The bot's own answer to the same question: it asks j7tracker's account API which handles the rules name are
     * on the feed and adds the ones it can (see feed/j7accounts.ts). `untracked` lists the handles the feed does
     * not deliver, each with the server's reason; `checkedAt` is null before the first pass.
     */
    tracking: {
      checkedAt: string | null;
      untracked: { handle: string; reason: string }[];
      /** The last pass failed outright (network, expired token); `untracked` is from the pass before. */
      error: string | null;
    };
  };
  inFlight: number;
  /** The last tweets the feed delivered, newest first, capped by the bot (FEED_RECENT_LIMIT in runtime/status.ts). */
  recentTweets: FeedTweet[];
  checks: CheckResult[];
  lastError: { at: string; message: string } | null;
  build: VersionInfo;
}

export interface InstanceView extends InstanceRecord {
  /** Heartbeat older than the staleness threshold while the pid is still alive: hung, or pid reuse. */
  stale: boolean;
  /** Runs on the same state directory as the dashboard serving this view. */
  here: boolean;
}

export interface DashboardIdentity {
  pid: number;
  startedAt: string;
  cwd: string;
  stateDir: string;
  rulesFile: string;
  cacheDir: string;
  home: string;
  envLive: boolean;
  build: VersionInfo;
}

export interface BotWarning {
  code: "cwd" | "rules" | "build" | "stale" | "starting" | "live-conflict" | "lock";
  message: string;
}

export interface BotOverview {
  dashboard: DashboardIdentity;
  instances: InstanceView[];
  /** The instance on this dashboard's state directory, if any. */
  here: InstanceView | null;
  warnings: BotWarning[];
  generatedAt: string;
}

export interface SettingsView {
  settings: Settings;
  file: string;
  exists: boolean;
  env: { live: boolean; canGenerate: boolean };
  /** What the running bot on this state directory has applied, or null when none runs. */
  applied: (InstanceRecord["settings"] & { effectiveMode: BotMode }) | null;
}

/** A rule as written in rules.yaml (before pair resolution and defaults), for the editor. */
export interface RawRule {
  type: "account" | "keyword";
  handle?: string;
  pattern?: string;
  handles?: string[];
  id?: string;
  /** A pair symbol or address, or "auto" for the namer to pick the pair the post is about. */
  pair: string;
  /** With `pair: auto`, the pair used when the namer finds no company in the post; the defaults' when unset. */
  fallbackPair?: string;
  keyword?: string;
  fallbackImage?: string;
  cooldownMinutes?: number;
  ruleCooldownMinutes?: number;
  includeReplies?: boolean;
  includeRetweets?: boolean;
  includeQuotes?: boolean;
  description?: string;
  requireImage?: boolean;
  minWords?: number;
  requireMeme?: boolean;
  /** The funny score a launch needs under this rule (0 to 10); the judge's default when unset, 0 never refuses. */
  minScore?: number;
  image?: "cached" | "generate" | "tweet" | "reuse";
}

export interface RawRulesDefaults {
  cooldownMinutes?: number;
  ruleCooldownMinutes?: number;
  includeReplies?: boolean;
  includeRetweets?: boolean;
  includeQuotes?: boolean;
  description?: string;
  maxPerHour?: number;
  maxPerDay?: number;
  /** The pair `pair: auto` rules fall back to. */
  fallbackPair?: string;
}

export interface RulesView {
  file: string;
  /** Hash of the file text; a save must present the etag it loaded, or it is refused. */
  etag: string;
  mtimeMs: number;
  raw: string;
  defaults: RawRulesDefaults | null;
  rules: RawRule[];
  /** Whether the file as it stands loads; the bot keeps its previous rules when it does not. */
  resolved: { ok: true; ids: string[] } | { ok: false; error: string };
  pairs: { symbol: string; name: string; available: boolean }[];
}

/** The editor's save payload: the whole rule list in priority order; `index` is the rule's position in the loaded file, null for a new one. */
export interface RulesEdit {
  etag: string;
  defaults: RawRulesDefaults | null;
  rules: (RawRule & { index: number | null })[];
}
