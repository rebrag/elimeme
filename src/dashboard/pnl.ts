/**
 * Pure money math for the dashboard. Everything here is deterministic and unit-tested; no I/O.
 * Raw on-chain amounts stay bigint until the last step so that USD rounding never feeds back into totals.
 */
import { formatUnits } from "viem";

const WAD = 10n ** 18n;

/** long.xyz reports USD amounts scaled by 1e18 as decimal strings. */
export function usdFromScaled(scaled: string | null | undefined): number | null {
  if (scaled === null || scaled === undefined || scaled === "") return null;
  try {
    return Number(formatUnits(BigInt(scaled), 18));
  } catch {
    return null;
  }
}

/** Converts a raw token amount to a float given its decimals. */
export function unitsToNumber(raw: bigint | string, decimals: number): number {
  const value = typeof raw === "bigint" ? raw : BigInt(raw);
  return Number(formatUnits(value, decimals));
}

export function weiToUsd(wei: bigint, ethUsd: number | null): number | null {
  if (ethUsd === null) return null;
  return unitsToNumber(wei, 18) * ethUsd;
}

export interface NumerairePriceInputs {
  /** Pool FDV in USD scaled by 1e18. */
  fdvUsdScaled: number | null;
  /** Pool FDV in raw numeraire units. */
  fdvRaw: number | null;
  /** Token price in USD. */
  priceUsd: number | null;
  /** Token price in raw numeraire units per whole token. */
  priceRaw: number | null;
}

/**
 * USD price of one whole numeraire token, derived from a pool that is priced in it. long.xyz reports both the FDV
 * and the token price in raw numeraire units and in USD, so either pair gives the numeraire's dollar price.
 */
export function numeraireUsd(input: NumerairePriceInputs, decimals: number): number | null {
  const scale = 10 ** decimals;
  const candidates: [number | null, number | null][] = [
    [input.fdvUsdScaled === null ? null : input.fdvUsdScaled / 1e18, input.fdvRaw],
    [input.priceUsd, input.priceRaw],
  ];
  for (const [usd, raw] of candidates) {
    if (usd === null || raw === null || usd <= 0 || raw <= 0) continue;
    const price = usd / (raw / scale);
    if (Number.isFinite(price) && price > 0) return price;
  }
  return null;
}

export function gasWeiOf(receipt: { gasUsed: bigint; effectiveGasPrice: bigint }): bigint {
  return receipt.gasUsed * receipt.effectiveGasPrice;
}

export function sumBig(values: Iterable<bigint | string | null | undefined>): bigint {
  let total = 0n;
  for (const v of values) {
    if (v === null || v === undefined) continue;
    total += typeof v === "bigint" ? v : BigInt(v);
  }
  return total;
}

/** Adds nullable USD values; null wins so a missing price never silently reads as zero in a total. */
export function addUsd(...values: (number | null)[]): number | null {
  let total = 0;
  for (const v of values) {
    if (v === null) return null;
    total += v;
  }
  return total;
}

export interface SummaryInputs {
  ethBalanceWei: bigint;
  ethUsd: number | null;
  /** Lifetime claimed fees; informational, already reflected in holdings. */
  claimedUsd: number;
  unclaimedUsd: number;
  tokenHoldingsUsd: (number | null)[];
  numeraireHoldingsUsd: (number | null)[];
  gasWeiLaunches: bigint;
  gasWeiClaims: bigint;
  gasWeiSwaps: bigint;
  /** ETH that sales of holdings paid out; it left "holdings" and lives in the ETH balance now. */
  receivedWeiSwaps: bigint;
  /** API credits (Claude, the image model) booked in the spend ledger, in USD. */
  apiUsd: number;
}

export interface SummaryTotals {
  ethBalanceUsd: number | null;
  holdingsUsd: number | null;
  gasUsd: number | null;
  /** Today's dollar value of the ETH that sales paid out. */
  soldUsd: number | null;
  netUsd: number | null;
}

/**
 * Net P&L = fees still claimable + current value of what the wallet holds from launches + ETH that sales of
 * those holdings paid out - gas paid - API credits spent. Claimed fees are not added on top: once claimed they
 * sit in the wallet and are counted as holdings until they are sold, and as sale proceeds after.
 */
export function summarize(input: SummaryInputs): SummaryTotals {
  const ethBalanceUsd = weiToUsd(input.ethBalanceWei, input.ethUsd);
  const holdingsUsd = addUsd(...input.tokenHoldingsUsd, ...input.numeraireHoldingsUsd);
  const gasUsd = weiToUsd(input.gasWeiLaunches + input.gasWeiClaims + input.gasWeiSwaps, input.ethUsd);
  const soldUsd = weiToUsd(input.receivedWeiSwaps, input.ethUsd);
  const netUsd =
    holdingsUsd === null || gasUsd === null || soldUsd === null
      ? null
      : input.unclaimedUsd + holdingsUsd + soldUsd - gasUsd - input.apiUsd;
  return { ethBalanceUsd, holdingsUsd, gasUsd, soldUsd, netUsd };
}

export { WAD };
