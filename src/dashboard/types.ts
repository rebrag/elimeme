/**
 * Wire types shared by the dashboard API server and the React app.
 * Type-only module: the web bundle imports it with `import type`, so nothing here may have a runtime footprint.
 * Bigints travel as decimal strings; USD values are numbers, null when a price source was unavailable.
 */
import type { Address, Hex } from "viem";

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

/** The post that triggered a launch, as X's public embed endpoint describes it. */
export interface TweetView {
  id: string;
  url: string;
  text: string;
  authorName: string;
  /** Handle without the @, lower-cased. */
  authorHandle: string;
  mediaUrls: string[];
  fetchedAt: string;
}

export interface TokenView {
  address: Address;
  ticker: string;
  name: string;
  imageUrl: string;
  pair: { symbol: string; name: string; address: Address; decimals: number };
  links: { tweet: string; long: string; explorer: string; x: string | null };
  launch: { txHash: Hex | null; startedAt: string; handle: string; gasWei: string | null };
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
  /** unclaimed + holdings + sold - gas (claimed fees sit in holdings until sold); null when a needed price was unavailable. */
  netUsd: number | null;
  tokenCount: number;
  failedLaunches: number;
  generatedAt: string;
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
}
