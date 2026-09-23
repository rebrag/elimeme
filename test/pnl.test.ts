import { describe, expect, it } from "vitest";
import {
  addUsd,
  gasWeiOf,
  numeraireUsd,
  summarize,
  sumBig,
  unitsToNumber,
  usdFromScaled,
  weiToUsd,
} from "../src/dashboard/pnl.js";

describe("pnl helpers", () => {
  it("converts long.xyz 1e18-scaled USD strings", () => {
    expect(usdFromScaled("2810400859496658642")).toBeCloseTo(2.8104, 4);
    expect(usdFromScaled("0")).toBe(0);
    expect(usdFromScaled(null)).toBeNull();
    expect(usdFromScaled("not a number")).toBeNull();
  });

  it("derives the numeraire's dollar price from the pool's FDV pair, then from the price pair", () => {
    // $RIA: fdv 436.577 RBLX == $19,886 -> about $45.55 per RBLX token.
    const fromFdv = numeraireUsd(
      { fdvUsdScaled: 19886102262091400000000, fdvRaw: 436577437148000000000, priceUsd: null, priceRaw: null },
      18,
    );
    expect(fromFdv).toBeCloseTo(45.55, 1);
    const fromPrice = numeraireUsd(
      { fdvUsdScaled: 0, fdvRaw: 0, priceUsd: 2.00437956055e-5, priceRaw: 436577437148 },
      18,
    );
    expect(fromPrice).toBeCloseTo(45.9, 0);
    expect(numeraireUsd({ fdvUsdScaled: null, fdvRaw: null, priceUsd: null, priceRaw: null }, 18)).toBeNull();
    expect(numeraireUsd({ fdvUsdScaled: 0, fdvRaw: 0, priceUsd: 0, priceRaw: 0 }, 18)).toBeNull();
  });

  it("computes gas and USD conversions", () => {
    expect(gasWeiOf({ gasUsed: 21_000n, effectiveGasPrice: 2n })).toBe(42_000n);
    expect(weiToUsd(10n ** 18n, 2500)).toBe(2500);
    expect(weiToUsd(10n ** 18n, null)).toBeNull();
    expect(unitsToNumber("1500000", 6)).toBe(1.5);
    expect(sumBig(["1", 2n, null, undefined, "3"])).toBe(6n);
  });

  it("propagates unknown prices as null instead of zero", () => {
    expect(addUsd(1, 2)).toBe(3);
    expect(addUsd(1, null)).toBeNull();
    expect(addUsd()).toBe(0);
  });

  it("summarizes net P&L as claimable + holdings + sold - gas - API credits, without double counting claimed fees", () => {
    const totals = summarize({
      ethBalanceWei: 10n ** 16n,
      ethUsd: 2000,
      claimedUsd: 5,
      unclaimedUsd: 10,
      tokenHoldingsUsd: [1, 2],
      numeraireHoldingsUsd: [3],
      gasWeiLaunches: 10n ** 15n,
      gasWeiClaims: 10n ** 15n,
      gasWeiSwaps: 5n * 10n ** 14n,
      receivedWeiSwaps: 10n ** 15n,
      apiUsd: 0.75,
    });
    expect(totals.ethBalanceUsd).toBe(20);
    expect(totals.holdingsUsd).toBe(6);
    expect(totals.gasUsd).toBe(5);
    expect(totals.soldUsd).toBe(2);
    expect(totals.netUsd).toBe(12.25);
  });

  it("leaves net P&L unknown without an ETH price or a token price", () => {
    const base = {
      ethBalanceWei: 0n,
      claimedUsd: 1,
      unclaimedUsd: 1,
      tokenHoldingsUsd: [1],
      numeraireHoldingsUsd: [],
      gasWeiLaunches: 1n,
      gasWeiClaims: 0n,
      gasWeiSwaps: 0n,
      receivedWeiSwaps: 0n,
      apiUsd: 0,
    };
    expect(summarize({ ...base, ethUsd: null }).netUsd).toBeNull();
    expect(summarize({ ...base, ethUsd: 1, tokenHoldingsUsd: [null] }).netUsd).toBeNull();
  });
});
