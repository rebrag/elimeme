import type { ClaimRecord, Portfolio, TokenView } from "../../../src/dashboard/types.js";

/**
 * What a fee claim has cost in gas so far on Robinhood Chain (five confirmed claims averaged 0.000032 ETH on
 * 2026-09-20). Shown next to the total so a claim of a few cents is a knowing choice.
 */
export const CLAIM_GAS_ETH = 0.000032;

/** Below this much claimable USD a token is left unticked by default: the gas would eat most of it. */
export const DUST_USD = 0.25;

export interface ClaimableRow {
  token: TokenView;
  /** Claimable fees in USD; null when long.xyz gave no price. */
  usd: number | null;
  /** Newest claim for the token when it is still confirming; the row shows it instead of a checkbox. */
  pending: ClaimRecord | null;
  /** Ticked by default: worth the gas, and nothing already in flight. */
  preselected: boolean;
}

function hasUnclaimed(t: TokenView): boolean {
  return t.fees !== null && (t.fees.unclaimed0 !== "0" || t.fees.unclaimed1 !== "0");
}

/**
 * Every launched token with fees waiting in its pool, biggest first, with the claim that may already be running
 * for it. `claims` is the dashboard's claim history, newest first.
 */
export function claimableRows(portfolio: Portfolio, claims: readonly ClaimRecord[]): ClaimableRow[] {
  const pendingByToken = new Map<string, ClaimRecord>();
  for (const c of claims) {
    const key = c.tokenAddress.toLowerCase();
    if (c.status === "pending" && !pendingByToken.has(key)) pendingByToken.set(key, c);
  }
  return portfolio.tokens
    .filter(hasUnclaimed)
    .map((token) => {
      const usd = token.fees?.unclaimedUsd ?? null;
      const pending = pendingByToken.get(token.address.toLowerCase()) ?? token.claim;
      const running = pending?.status === "pending" ? pending : null;
      return { token, usd, pending: running, preselected: running === null && usd !== null && usd >= DUST_USD };
    })
    .sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1));
}

/** Gas for `count` claims in USD at the given ETH price; null without a price. */
export function claimGasUsd(count: number, ethUsd: number | null): number | null {
  return ethUsd === null ? null : count * CLAIM_GAS_ETH * ethUsd;
}
