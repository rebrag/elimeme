/**
 * Wire types shared by the dashboard API server and the React app.
 * Type-only module: the web bundle imports it with `import type`, so nothing here may have a runtime footprint.
 * Bigints travel as decimal strings; USD values are numbers, null when a price source was unavailable.
 */
import type { Address, Hex } from "viem";
import type { FeedNotice, FeedNoticeType, NoticeAccount, NoticePost } from "../feed/notices.js";
import type { FeedPlatform } from "../feed/platforms.js";
import type { AuthorProfile, TweetKind, TweetStats } from "../feed/types.js";

export type {
  AuthorProfile,
  FeedNotice,
  FeedNoticeType,
  FeedPlatform,
  NoticeAccount,
  NoticePost,
  TweetKind,
  TweetStats,
};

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
  /** Blue check; false when the source did not say. */
  verified: boolean;
  mediaUrls: string[];
}

/** The post a reply answers or a quote wraps, as a preview shows it inside the tweet's card. */
export interface NestedTweetView extends TweetContent {
  createdAt: string | null;
  stats: TweetStats | null;
}

/**
 * A post as X's public embed endpoint describes it: the trigger of a launch, or any feed tweet the preview asks
 * about. Records before version 2 lack the counts and the nested post; they are refetched once.
 */
export interface TweetView extends TweetContent {
  version: number;
  kind: "original" | "reply" | "quote";
  /** When it was posted; null when the embed payload did not say. */
  createdAt: string | null;
  /** Its own counts; null on a record fetched before they were kept. X never says how often it was reposted. */
  stats: TweetStats | null;
  /** Who a reply answers, even when the answered post itself is gone. */
  replyTo: { handle: string; id: string } | null;
  /** The quoted or answered post, when X served it. */
  parent: NestedTweetView | null;
  fetchedAt: string;
  /**
   * The author's followers and join date, looked up separately (X's embed endpoint has neither) and laid over the
   * record when it is served; null when no lookup has succeeded yet.
   */
  profile: AuthorProfile | null;
}

/** Where the dashboard learned of a launch: the bot's own log, or the chain (launched from this wallet elsewhere). */
export type LaunchOrigin = "bot" | "chain";

/** The image mode a launch ran with, after the global override: a rule's `image` value. */
export type LaunchImageMode = Exclude<ImageSource, "rules">;

/**
 * Where a launch's picture actually came from. `cached` is the pre-generated keyword picture (or the tweet's own
 * picture of an animal on a `cached` rule), `fallback` the rule's fallback file.
 */
export type PictureSource = "tweet" | "generated" | "remixed" | "cached" | "fallback" | "reused";

/** The existing gmgn.ai coin whose logo a `reuse` launch copied. */
export interface BorrowedLogo {
  /** gmgn's chain id, e.g. `sol`, `bsc`, `robinhood`. */
  chain: string;
  /** Null only on launches backfilled from logs written before the address was logged. */
  address: string | null;
  name: string;
  symbol: string;
  /** `name`: the coin's name matched the launch's name. `ticker`: the coin's symbol is a ticker the launch could use. */
  tier: "name" | "ticker";
  /**
   * On a `ticker` match, the free ticker candidate the coin's symbol matched, which the launch then used. Null on a
   * `name` match, and on records backfilled from logs written before the launch took the ticker from the logo.
   */
  ticker: string | null;
  /** All-time-high market cap as gmgn reports it; can be inflated on thin coins. */
  athMarketCapUsd: number;
  holders: number;
  /** gmgn's copy of the logo. */
  logoUrl: string;
}

/** How a launch got its picture, kept on the launch record so it can be compared against what the coin earned. */
export interface LaunchImage {
  mode: LaunchImageMode;
  source: PictureSource;
  /** The gmgn.ai search on `reuse` launches, kept on a miss too; null on every other mode. */
  reuse: {
    /** The words searched, in order. Empty when the search failed outright. */
    queries: string[];
    /** Null when no coin qualified and the picture came from a fallback. */
    borrowed: BorrowedLogo | null;
  } | null;
}

export interface TokenView {
  address: Address;
  ticker: string;
  name: string;
  /** Dashboard-relative URL of the logo, served through the image proxy so the browser never meets Cloudflare. */
  imageUrl: string;
  pair: { symbol: string; name: string; address: Address; decimals: number };
  /** `tweet` is null for a launch with no trigger tweet on record (see `launch.origin`). */
  /** `logoSource`: the gmgn.ai page of the coin whose logo a `reuse` launch copied, when its address is on record. */
  links: { tweet: string | null; long: string; explorer: string; x: string | null; logoSource: string | null };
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
    /** How the picture was chosen; null for launches found on chain or recorded before this was kept. */
    image: LaunchImage | null;
    /** The versions that decided the coin; null for launches found on chain or recorded before this was kept. */
    decisions: LaunchDecisions | null;
  };
  market: MarketView | null;
  fees: FeesView | null;
  holdings: HoldingsView;
  /** The trigger tweet's content; null when X would not serve it (deleted, protected, lookup failed). */
  tweet: TweetView | null;
  /** Latest claim for this token, if any. */
  claim: ClaimRecord | null;
  /** Per-source failures; the card still renders with the fields that loaded. */
  errors: string[];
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
  /** API credits booked in the spend ledger, and when the ledger starts (null while empty); nothing earlier is known. */
  apiUsd: number;
  apiSince: string | null;
  /**
   * unclaimed + holdings + sold - gas - API credits (claimed fees sit in holdings until sold); null when a needed
   * price was unavailable.
   */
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
  deploy?: DeployRecord;
  /** Last lines of the bot log when a start failed. */
  logTail?: string[];
}

// ---- Manual deploy: a coin launched by hand from the dashboard, off a feed tweet ----

export type DeployStatus = "pending" | "confirmed" | "failed";
/** Where a deploy is: queued, then the steps of `publishLaunch` in order, then done. */
export type DeployStep = "queued" | "upload-image" | "upload-metadata" | "prepare" | "broadcast" | "confirmed" | "done";

/** Where a staged picture came from. */
export type StagedSource = "tweet" | "parent" | "avatar" | "upload" | "url" | "generated" | "found";

/** A picture waiting under the cache directory to be launched with; the page shows it from `url`. */
export interface StagedImage {
  id: string;
  url: string;
  source: StagedSource;
  mime: string;
  bytes: number;
  /** The gmgn coin a found logo was copied from. */
  borrowed: BorrowedLogo | null;
  /** For a picture the image model drew: the model and the exact prompt it was sent. */
  generated: GeneratedPrompt | null;
}

export interface GeneratedPrompt {
  model: string;
  prompt: string;
}

/** What the namer was sent for a suggestion, so the page can show it. */
export interface NamerPrompt {
  model: string;
  /** The system prompt as one text, the versioned sections and the pair list joined. */
  system: string;
  /** The user message: the tweet, its parent, and the pair. */
  user: string;
}

export interface DeployRequest {
  tweetId: string;
  name: string;
  ticker: string;
  /** The pair's symbol. */
  pair: string;
  imageId: string;
  website?: string;
  /** The token description; the rules' default template when omitted. */
  description?: string;
}

export interface DeployRecord {
  id: string;
  tweetId: string;
  tweetUrl: string;
  /** Where the post is from; the coin's social link is labelled with it. */
  platform: FeedPlatform;
  handle: string;
  name: string;
  ticker: string;
  pairSymbol: string;
  numeraire: Address;
  image: { id: string; source: StagedSource; borrowed: BorrowedLogo | null };
  website: string | null;
  description: string;
  /** The dashboard ran with LIVE=false: everything but the transaction. */
  dryRun: boolean;
  status: DeployStatus;
  step: DeployStep;
  startedAt: string;
  finishedAt: string | null;
  imageCid: string | null;
  metadataCid: string | null;
  txHash: Hex | null;
  tokenAddress: Address | null;
  gasWei: string | null;
  error: string | null;
}

/** What the namer suggested for a post, for the deploy form's dropdowns. */
export interface DeployIdeas {
  tweetId: string;
  pair: string;
  pairOutcome: PairOutcome;
  candidates: { ticker: string; name: string; imagePrompt: string }[];
  keyword: string;
  prompt: NamerPrompt;
}

export interface TickerCheck {
  input: string;
  /** The ticker as the factory would see it; null when nothing valid is left of the input. */
  normalized: string | null;
  available: boolean;
  reason: "invalid" | "taken" | null;
  /** Free suffixed forms of a taken ticker. */
  suggestions: string[];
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

/**
 * Which version decides each part of a coin (see `src/config/decisions.ts` for what each id means and since when).
 * The pair: the rule's own, or Claude's pick of the company the post is about with the rule's pair as fallback.
 */
export type PairSource = "rule" | "namer";
/** How the ticker word of every candidate is chosen. */
export type TickerSource = "punchline" | "subject" | "company";
/** How a candidate's name is written around its ticker. */
export type NameSource = "around-ticker" | "phrase" | "spelled-joke";
/** Under the `namer` pair source: Claude named a listed pair, or picked none and the rule's pair was used. */
export type PairOutcome = "rule" | "chosen" | "fallback";

/** The versions a launch ran with, kept on its record so earnings can be compared per version. */
export interface LaunchDecisions {
  pair: PairSource;
  ticker: TickerSource;
  name: NameSource;
  image: ImageSource;
  pairOutcome: PairOutcome;
}

/** The editable part of settings.json; env values seed it when the file is missing. */
export interface SettingsSeeds {
  mode: BotMode;
  pairSource: PairSource;
  tickerSource: TickerSource;
  nameSource: NameSource;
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
 * rule moves it through "launching" to "launched" or "failed", unless the mode or the guard stopped it first.
 */
export type FeedOutcome = "unmatched" | "paused" | "skipped" | "launching" | "launched" | "failed";

/** The post a reply answers or a quote wraps, as far as the feed described it. */
export interface FeedParent {
  id: string;
  url: string;
  authorHandle: string;
  authorName: string;
  avatarUrl: string | null;
  verified: boolean;
  createdAt: string | null;
  /** Usually empty: the feed names the author and the dashboard fetches the rest on demand. */
  text: string;
  mediaUrls: string[];
  /** The parent's counts as the feed reported them, views included; null when it gave none. */
  stats: TweetStats | null;
}

/** The account whose post a repost repeats, as far as the feed described it. */
export interface FeedAuthor {
  handle: string;
  name: string;
  avatarUrl: string | null;
  verified: boolean;
}

/** One tweet the feed delivered, with what the bot made of it; the newest first in the registry record. */
export interface FeedTweet extends TweetContent {
  /** Video files, for a play badge; the feed carries them for the non-X platforms. */
  videoUrls: string[];
  kind: TweetKind;
  /** Which platform the post is from; only X posts can match a rule. */
  platform: FeedPlatform;
  /**
   * For a retweet: who wrote the post. The author fields name the account that reposted it (that is whom the
   * rules match on) while the id, text and pictures are the original post's; null for anything but a retweet.
   */
  originalAuthor: FeedAuthor | null;
  /** How j7tracker labels the account ("Crypto trader / KOL"); null when the feed gave none. */
  label: string | null;
  /** The author's follower count as the feed reported it with the tweet; null when it gave none. */
  followers: number | null;
  /** When the author's account was created (ISO); the feed says so for a few accounts only. */
  joinedAt: string | null;
  /** When it was posted, and when the feed delivered it. */
  createdAt: string;
  receivedAt: string;
  parent: FeedParent | null;
  /** Id of the rule that matched, or null when none did. */
  rule: string | null;
  outcome: FeedOutcome;
  /** Why it was skipped, what launched (name and ticker), or the launch error. */
  detail: string | null;
}

// ---- The dashboard's own feed: its socket to j7tracker, kept whether or not a bot runs ----

/** A post as the dashboard's feed keeps it; the bot's verdict is merged in by id on the page. */
export interface FeedPost extends Omit<FeedTweet, "rule" | "outcome" | "detail"> {
  type: "post";
  /** Delivered as history after a connect: its `receivedAt` is its `createdAt`, and it never alerts. */
  backlog: boolean;
  /** When j7tracker said the post was removed. */
  deletedAt: string | null;
}

export type FeedItem = FeedPost | FeedNotice;

export interface FeedStatus {
  connected: boolean;
  connectedAt: string | null;
  lastEventAt: string | null;
  lastItemAt: string | null;
  /** Why nothing arrives: no token, an auth error, a connect error; null while all is well. */
  error: string | null;
}

export interface FeedSnapshot {
  /** The number of the last change; every stream event carries the next one. */
  seq: number;
  status: FeedStatus;
  /** Newest first, at most FEED_LIMIT of them. */
  items: FeedItem[];
}

/** What the SSE stream sends: the whole snapshot first, then each change. */
export type FeedStreamEvent = { seq: number } & (
  | { type: "snapshot"; snapshot: FeedSnapshot }
  | { type: "item"; item: FeedItem }
  | { type: "patch"; id: string; patch: Partial<FeedPost> }
  | { type: "status"; status: FeedStatus }
);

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
  pairSource: PairSource;
  tickerSource: TickerSource;
  nameSource: NameSource;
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

/** A rule as written in the rules file (before pair resolution and defaults), for the editor. */
export interface RawRule {
  type: "account" | "keyword";
  handle?: string;
  pattern?: string;
  handles?: string[];
  id?: string;
  pair: string;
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
}

export interface RulesView {
  /** The wallet the rules belong to. */
  account: Address;
  /** Where they are stored: ELIMEME_HOME/accounts/<address>/rules.yaml, or the RULES_FILE override. */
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

// ---- API credits: every paid call the bot and its scripts make, from STATE_DIR/spend.jsonl ----

export type SpendProvider = "anthropic" | "openai";

/**
 * What a paid call was for. `naming` names the coin (Claude, once per launch); `image-check` asks Claude whether
 * the tweet's picture is a meme or shows an animal; the `picture-*` calls draw a logo with the image model: from
 * the tweet's picture (`remix`), from the coin idea (`fresh`), or a reusable one for a keyword (`keyword`).
 */
export type SpendPurpose = "naming" | "image-check" | "picture-remix" | "picture-fresh" | "picture-keyword";

/** The tweet a call was made for; absent for calls outside a launch (image pregeneration, probes). */
export interface SpendTag {
  tweetId: string;
  handle: string;
  ruleId: string;
  /** The launch ran as a dry run: the credits were spent, but no coin could come of it. */
  dryRun: boolean;
}

/** Billed tokens of one call. `input` is uncached input (text and image); the cache fields are Claude's. */
export interface SpendTokens {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

/** One paid API call, appended to the ledger as it returns (or fails). */
export interface SpendCall {
  v: 1;
  type: "call";
  at: string;
  /** Which process made it: "bot", or the script's name ("dry-launch", "name-probe", "pregenerate"). */
  source: string;
  provider: SpendProvider;
  purpose: SpendPurpose;
  model: string;
  ok: boolean;
  error: string | null;
  ms: number;
  /** null when the call failed before the API reported usage. */
  tokens: SpendTokens | null;
  /**
   * USD at the list prices of the day. `tokens`: measured tokens times the model's rates. `per-image`: OpenAI
   * reported no usage, so the per-picture list price. null usd: a failed call (it may still have been billed) or a
   * model with no price on file.
   */
  usd: number | null;
  basis: "tokens" | "per-image" | null;
  tag: SpendTag | null;
}

export type SpendOutcomeKind = "launched" | "skipped" | "failed";

/** How a launch attempt ended, appended once it settles, so each call can be tied to what it bought. */
export interface SpendOutcome {
  v: 1;
  type: "outcome";
  at: string;
  tweetId: string;
  outcome: SpendOutcomeKind;
  detail: string | null;
  dryRun: boolean;
}

export type SpendEntry = SpendCall | SpendOutcome;

export type SpendRange = "24h" | "7d" | "30d" | "all";

/** What happened to the tweet a call was made for; `pending` while its launch is in flight or never reported. */
export type SpendCallOutcome = SpendOutcomeKind | "pending" | "none";

export interface SpendCallView extends SpendCall {
  outcome: SpendCallOutcome;
  outcomeDetail: string | null;
}

export interface SpendPurposeRow {
  purpose: SpendPurpose;
  provider: SpendProvider;
  calls: number;
  failed: number;
  usd: number;
  tokens: SpendTokens;
}

/** Spend per account and rule; calls outside a launch are grouped under their source with a null handle. */
export interface SpendAccountRow {
  handle: string | null;
  ruleId: string | null;
  source: string;
  /** Tweets that cost something, and how they ended. */
  tweets: number;
  launched: number;
  dryRuns: number;
  skipped: number;
  failed: number;
  usd: number;
  /** Credits spent on tweets that did not become a live coin: skipped, failed, or dry runs. */
  wastedUsd: number;
}

export interface SpendDay {
  /** Local calendar day, YYYY-MM-DD. */
  date: string;
  usd: number;
  byPurpose: Partial<Record<SpendPurpose, number>>;
}

export interface SpendView {
  file: string;
  /** When the ledger's first entry was written; null while it is empty. Nothing before it is counted. */
  since: string | null;
  generatedAt: string;
  totals: { today: number; last7d: number; last30d: number; all: number };
  range: SpendRange;
  /** Everything below covers `range`. */
  usd: number;
  calls: number;
  /** Calls that failed: cost unknown, and not in `usd`, though a provider may have billed some. */
  failedCalls: number;
  /** Calls priced at nothing because their model has no price on file. */
  unpricedCalls: number;
  liveLaunches: number;
  /** All credits in the range over the live launches in it: what one real coin cost, waste included. */
  perLiveLaunch: number | null;
  wastedUsd: number;
  byPurpose: SpendPurposeRow[];
  byAccount: SpendAccountRow[];
  bySource: { source: string; calls: number; usd: number }[];
  /** The last 30 days, oldest first, whatever the range. */
  daily: SpendDay[];
  /** The newest calls in the range, newest first. */
  recent: SpendCallView[];
  /** Ledger lines that could not be parsed and were skipped. */
  malformed: number;
}
