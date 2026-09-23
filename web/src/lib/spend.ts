import type { SpendCallOutcome, SpendDay, SpendPurpose, SpendRange } from "../../../src/dashboard/types.js";

export const RANGES: { value: SpendRange; label: string; long: string }[] = [
  { value: "24h", label: "24h", long: "the last 24 hours" },
  { value: "7d", label: "7d", long: "the last 7 days" },
  { value: "30d", label: "30d", long: "the last 30 days" },
  { value: "all", label: "All", long: "all time" },
];

export const PURPOSES: Record<SpendPurpose, { label: string; hint: string }> = {
  naming: { label: "Coin naming", hint: "Claude names the coin and picks the ticker, once per launch" },
  "image-check": {
    label: "Meme / animal check",
    hint: "Claude looks at the tweet's picture: on requireMeme rules, and on the cached image mode",
  },
  "picture-remix": { label: "Logo from the tweet's picture", hint: "The image model redraws the tweet's picture" },
  "picture-fresh": { label: "Logo from the coin idea", hint: "The image model draws the coin idea's scene" },
  "picture-keyword": {
    label: "Keyword picture",
    hint: "The image model draws a reusable picture for a keyword (pregeneration, or a cache miss)",
  },
};

/** The chart's three series: what the bot pays for, in the order a launch pays for it. */
export const GROUPS = [
  { key: "check", label: "Image check", purposes: ["image-check"], color: "var(--series-1)" },
  { key: "naming", label: "Naming", purposes: ["naming"], color: "var(--series-2)" },
  {
    key: "pictures",
    label: "Pictures",
    purposes: ["picture-remix", "picture-fresh", "picture-keyword"],
    color: "var(--series-3)",
  },
] as const satisfies readonly { key: string; label: string; purposes: readonly SpendPurpose[]; color: string }[];

export type GroupKey = (typeof GROUPS)[number]["key"];

export function groupTotals(day: SpendDay): Record<GroupKey, number> {
  const out = { check: 0, naming: 0, pictures: 0 } as Record<GroupKey, number>;
  for (const g of GROUPS) {
    for (const p of g.purposes) out[g.key] += day.byPurpose[p] ?? 0;
  }
  return out;
}

export const OUTCOMES: Record<SpendCallOutcome, { label: string; badge: string }> = {
  launched: { label: "launched", badge: "badge--confirmed" },
  skipped: { label: "skipped", badge: "" },
  failed: { label: "failed", badge: "badge--failed" },
  pending: { label: "in flight", badge: "badge--pending" },
  none: { label: "no launch", badge: "" },
};

/**
 * API credits are fractions of a cent per call, so they keep more digits than the wallet's dollars do:
 * "$0.0048" for a call, "$0.042" for a picture, "$1.27" for a day.
 */
export function formatCredits(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return "-";
  if (usd === 0) return "$0";
  if (usd < 0.0001) return "<$0.0001";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

/** An SDK error as one short line: `404 {"type":"error","error":{"message":"model: x"}}` becomes `404: model: x`. */
export function shortError(error: string | null): string {
  if (!error) return "failed";
  const m = /^(\d{3}) (\{.*\})$/s.exec(error);
  if (m) {
    try {
      const body = JSON.parse(m[2] as string) as { error?: { message?: string } };
      if (body.error?.message) return `${m[1]}: ${body.error.message}`;
    } catch {
      /* not JSON after all; show it as it came */
    }
  }
  return error;
}

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export function formatTokens(n: number): string {
  return n < 1000 ? String(n) : compact.format(n);
}

/** The largest daily total rounded up to a readable axis top whose half is readable too: 0.4 -> $0.40 and $0.20. */
export function niceMax(value: number): number {
  if (!(value > 0)) return 0.01;
  const exp = Math.floor(Math.log10(value));
  for (const m of [1, 1.2, 1.6, 2, 3, 4, 5, 6, 8, 10]) {
    const top = m * 10 ** exp;
    if (top >= value) return top;
  }
  return 10 ** (exp + 1);
}

/** "Sep 23" for an axis label or tooltip, from a local YYYY-MM-DD day. */
export function dayLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
