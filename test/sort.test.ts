import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import type { TokenView } from "../src/dashboard/types.js";
import { DEFAULT_DIRECTION, SORT_KEYS, SORT_LABELS, sortTokens, sortValue } from "../web/src/lib/sort.js";

function token(over: {
  ticker: string;
  startedAt: string;
  marketCapUsd?: number | null;
  unclaimedUsd?: number | null;
  gasWei?: string | null;
  fees?: boolean;
  score?: number;
}): TokenView {
  const address: Address = `0x${over.ticker.padEnd(40, "0")}`;
  return {
    address,
    ticker: over.ticker,
    name: `${over.ticker} coin`,
    imageUrl: "",
    pair: { symbol: "TSLA", name: "Tesla", address, decimals: 18 },
    links: { tweet: "https://x.com/a/status/1", long: "", explorer: "", x: null },
    launch: { txHash: null, startedAt: over.startedAt, handle: "a", gasWei: over.gasWei ?? null, origin: "bot" },
    market:
      over.marketCapUsd === undefined
        ? null
        : {
            status: "stall",
            pool: "auction",
            priceUsd: null,
            marketCapUsd: over.marketCapUsd,
            fdvUsd: null,
            volume24hUsd: null,
            priceChange24h: null,
            poolId: null,
          },
    fees:
      over.fees === false
        ? null
        : {
            available: true,
            claimedUsd: 0,
            unclaimedUsd: over.unclaimedUsd ?? 0,
            claimed0: "0",
            claimed1: "0",
            unclaimed0: "0",
            unclaimed1: "0",
            claimedToken: "0",
            claimedNumeraire: "0",
            unclaimedToken: "0",
            unclaimedNumeraire: "0",
            fetchedAt: "",
          },
    holdings: { tokenBalance: "0", tokenUsd: 0, numeraireBalance: "0", numeraireUsd: 0 },
    tweet: null,
    claim: null,
    verdict: over.score === undefined ? null : { score: over.score, joke: "a pun", threshold: 7, hook: null },
    errors: [],
  };
}

const a = token({ ticker: "AAA", startedAt: "2026-01-03T00:00:00Z", marketCapUsd: 30, unclaimedUsd: 1, gasWei: "300" });
const b = token({ ticker: "BBB", startedAt: "2026-01-02T00:00:00Z", marketCapUsd: 10, unclaimedUsd: 3, gasWei: "100" });
const c = token({ ticker: "CCC", startedAt: "2026-01-01T00:00:00Z", marketCapUsd: 20, fees: false, gasWei: "200" });
const unknown = token({ ticker: "ZZZ", startedAt: "2026-01-04T00:00:00Z" });

describe("sortTokens", () => {
  it("has a label and a default direction for every key", () => {
    for (const key of SORT_KEYS) {
      expect(SORT_LABELS[key]).toBeTruthy();
      expect(DEFAULT_DIRECTION[key]).toMatch(/^(asc|desc)$/);
    }
  });

  it("orders by launch time, ticker and numeric fields in both directions", () => {
    const tickers = (list: TokenView[]) => list.map((t) => t.ticker);
    expect(tickers(sortTokens([a, b, c], "launched", "desc"))).toEqual(["AAA", "BBB", "CCC"]);
    expect(tickers(sortTokens([a, b, c], "launched", "asc"))).toEqual(["CCC", "BBB", "AAA"]);
    expect(tickers(sortTokens([b, c, a], "ticker", "asc"))).toEqual(["AAA", "BBB", "CCC"]);
    expect(tickers(sortTokens([a, b, c], "marketCap", "desc"))).toEqual(["AAA", "CCC", "BBB"]);
    expect(tickers(sortTokens([a, b, c], "marketCap", "asc"))).toEqual(["BBB", "CCC", "AAA"]);
    expect(tickers(sortTokens([a, b, c], "launchGas", "desc"))).toEqual(["AAA", "CCC", "BBB"]);
  });

  it("sinks tokens without a value to the bottom in either direction", () => {
    const tickers = (list: TokenView[]) => list.map((t) => t.ticker);
    expect(tickers(sortTokens([unknown, a, b, c], "marketCap", "desc"))).toEqual(["AAA", "CCC", "BBB", "ZZZ"]);
    expect(tickers(sortTokens([unknown, a, b, c], "marketCap", "asc"))).toEqual(["BBB", "CCC", "AAA", "ZZZ"]);
    // CCC has no fee record at all, ZZZ has none either: both sink, newest of the two first.
    expect(tickers(sortTokens([c, unknown, a, b], "claimable", "desc"))).toEqual(["BBB", "AAA", "ZZZ", "CCC"]);
  });

  it("breaks ties by newest launch and never mutates its input", () => {
    const list = [c, b, a];
    const sorted = sortTokens(list, "pair", "asc");
    expect(sorted.map((t) => t.ticker)).toEqual(["AAA", "BBB", "CCC"]);
    expect(list.map((t) => t.ticker)).toEqual(["CCC", "BBB", "AAA"]);
    expect(sortValue(a, "handle")).toBe("a");
  });
});
