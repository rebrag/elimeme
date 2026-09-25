import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import type { ClaimRecord, Portfolio, TokenView } from "../src/dashboard/types.js";
import { claimableRows, claimGasUsd, CLAIM_GAS_ETH, DUST_USD } from "../web/src/lib/claims.js";

function token(ticker: string, unclaimedUsd: number | null, raw: string, claim: ClaimRecord | null = null): TokenView {
  const address: Address = `0x${ticker.padEnd(40, "0")}`;
  return {
    address,
    ticker,
    name: ticker,
    imageUrl: "",
    pair: { symbol: "TSLA", name: "Tesla", address, decimals: 18 },
    links: { tweet: "", long: "", explorer: "", x: null, logoSource: null },
    launch: {
      txHash: null,
      startedAt: "2026-01-01T00:00:00Z",
      handle: "a",
      gasWei: null,
      origin: "bot",
      image: null,
      decisions: null,
    },
    market: null,
    fees: {
      available: true,
      claimedUsd: 0,
      unclaimedUsd,
      claimed0: "0",
      claimed1: "0",
      unclaimed0: raw,
      unclaimed1: "0",
      claimedToken: "0",
      claimedNumeraire: "0",
      unclaimedToken: raw,
      unclaimedNumeraire: "0",
      fetchedAt: "",
    },
    holdings: { tokenBalance: "0", tokenUsd: 0, numeraireBalance: "0", numeraireUsd: 0 },
    tweet: null,
    claim,
    errors: [],
  };
}

function claim(tokenAddress: Address, status: ClaimRecord["status"], id = "c1"): ClaimRecord {
  return {
    id,
    tokenAddress,
    txHash: null,
    status,
    startedAt: "2026-01-01T00:00:00Z",
    finishedAt: null,
    expectedFees0: "1",
    expectedFees1: "0",
    currency0: tokenAddress,
    currency1: tokenAddress,
    gasWei: null,
    error: null,
  };
}

const big = token("BIG", 12.5, "500");
const small = token("SMALL", 0.04, "3");
const unpriced = token("NOPRICE", null, "9");
const empty = token("EMPTY", 0, "0");
const busy = token("BUSY", 3, "77");

const portfolio = {
  summary: { ethUsd: 2500 },
  tokens: [small, busy, big, empty, unpriced],
} as unknown as Portfolio;

describe("claimableRows", () => {
  it("lists tokens with fees waiting, biggest first, and ticks the ones worth the gas", () => {
    const rows = claimableRows(portfolio, []);
    expect(rows.map((r) => r.token.ticker)).toEqual(["BIG", "BUSY", "SMALL", "NOPRICE"]);
    expect(rows.map((r) => r.preselected)).toEqual([true, true, false, false]);
    expect(rows.every((r) => r.pending === null)).toBe(true);
    expect(DUST_USD).toBeGreaterThan(CLAIM_GAS_ETH * 2500);
  });

  it("shows a claim that is already confirming instead of offering the token again", () => {
    const running = claim(busy.address, "pending", "p1");
    const rows = claimableRows(portfolio, [running, claim(big.address, "confirmed", "old")]);
    const row = rows.find((r) => r.token.ticker === "BUSY")!;
    expect(row.pending).toBe(running);
    expect(row.preselected).toBe(false);
    expect(rows.find((r) => r.token.ticker === "BIG")?.pending).toBeNull();
    // The token's own latest claim counts too, for a page that has not reloaded the history yet.
    const adopted = claimableRows(
      { ...portfolio, tokens: [token("OWN", 5, "10", claim(big.address, "pending", "own"))] },
      [],
    );
    expect(adopted[0]?.pending?.id).toBe("own");
  });

  it("prices the gas for a batch", () => {
    expect(claimGasUsd(3, 2500)).toBeCloseTo(3 * CLAIM_GAS_ETH * 2500, 9);
    expect(claimGasUsd(3, null)).toBeNull();
  });
});
