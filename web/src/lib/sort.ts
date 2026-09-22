import type { TokenView } from "../../../src/dashboard/types.js";

/** Everything a card shows that is worth ordering the grid by. */
export const SORT_KEYS = [
  "launched",
  "ticker",
  "name",
  "pair",
  "handle",
  "price",
  "priceChange",
  "marketCap",
  "volume24h",
  "claimable",
  "claimed",
  "holding",
  "launchGas",
  "score",
] as const;
export type SortKey = (typeof SORT_KEYS)[number];
export type SortDirection = "asc" | "desc";

export const SORT_LABELS: Record<SortKey, string> = {
  launched: "Launch time",
  ticker: "Ticker",
  name: "Name",
  pair: "Pair",
  handle: "Account",
  price: "Price",
  priceChange: "24h change",
  marketCap: "Market cap",
  volume24h: "24h volume",
  claimable: "Claimable fees",
  claimed: "Claimed fees",
  holding: "Holding value",
  launchGas: "Launch gas",
  score: "Funny score",
};

/** The direction that reads naturally when a key is first picked: newest, biggest, and alphabetical A to Z. */
export const DEFAULT_DIRECTION: Record<SortKey, SortDirection> = {
  launched: "desc",
  ticker: "asc",
  name: "asc",
  pair: "asc",
  handle: "asc",
  price: "desc",
  priceChange: "desc",
  marketCap: "desc",
  volume24h: "desc",
  claimable: "desc",
  claimed: "desc",
  holding: "desc",
  launchGas: "desc",
  score: "desc",
};

type SortValue = number | string | null;

/** Wei as a float; precision loss above 2^53 wei only matters for equality, never for ordering. */
function gasNumber(wei: string | null): number | null {
  if (wei === null) return null;
  const n = Number(wei);
  return Number.isFinite(n) ? n : null;
}

export function sortValue(token: TokenView, key: SortKey): SortValue {
  switch (key) {
    case "launched":
      return Date.parse(token.launch.startedAt) || 0;
    case "ticker":
      return token.ticker.toLowerCase();
    case "name":
      return token.name.toLowerCase();
    case "pair":
      return token.pair.symbol.toLowerCase();
    case "handle":
      return token.launch.handle ? token.launch.handle.toLowerCase() : null;
    case "price":
      return token.market?.priceUsd ?? null;
    case "priceChange":
      return token.market?.priceChange24h ?? null;
    case "marketCap":
      return token.market?.marketCapUsd ?? null;
    case "volume24h":
      return token.market?.volume24hUsd ?? null;
    case "claimable":
      return token.fees?.unclaimedUsd ?? null;
    case "claimed":
      return token.fees?.claimedUsd ?? null;
    case "holding":
      return token.holdings.tokenUsd;
    case "launchGas":
      return gasNumber(token.launch.gasWei);
    case "score":
      return token.verdict?.score ?? null;
  }
}

function compare(a: SortValue, b: SortValue): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === "string" && typeof b === "string") return a.localeCompare(b);
  return Number(a) - Number(b);
}

/**
 * Stable sort; unknown values (no price feed, no fee record) always sink to the bottom regardless of direction,
 * and ties fall back to newest launch first so the order never jitters between polls.
 */
export function sortTokens(tokens: readonly TokenView[], key: SortKey, direction: SortDirection): TokenView[] {
  const sign = direction === "asc" ? 1 : -1;
  return tokens
    .map((token, index) => ({ token, index, value: sortValue(token, key) }))
    .sort((x, y) => {
      if (x.value === null || y.value === null) return compare(x.value, y.value);
      const primary = compare(x.value, y.value) * sign;
      if (primary !== 0) return primary;
      const byLaunch = compare(sortValue(y.token, "launched"), sortValue(x.token, "launched"));
      return byLaunch !== 0 ? byLaunch : x.index - y.index;
    })
    .map((x) => x.token);
}

export function isSortKey(value: unknown): value is SortKey {
  return typeof value === "string" && (SORT_KEYS as readonly string[]).includes(value);
}
