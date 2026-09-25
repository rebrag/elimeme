/**
 * Rebuilds the picture provenance of launches recorded before the launch record kept it, from the bot's log.
 *
 * Only reuse hits can be rebuilt: their "logo reused" line names the tweet, what was searched and the coin copied.
 * Every other image line ("ticker and image chosen") carries no tweet id and interleaves with concurrent launches,
 * so guessing at those would record wrong data.
 */
import type { LaunchImage } from "../dashboard/types.js";
import type { LaunchRecord } from "./state.js";

interface ReusedLine {
  msg: "logo reused";
  tweetId: string;
  query: string[];
  pick: {
    chain: string;
    /** Logged from 2026-09-24 on; older lines have none. */
    address?: string;
    name: string;
    symbol: string;
    tier: "name" | "ticker";
    /** Logged from 2026-09-25 on, when the launch started taking its ticker from the borrowed coin. */
    ticker?: string | null;
    ath: number;
    holders: number;
    logo: string;
  };
}

function isReusedLine(j: unknown): j is ReusedLine {
  if (typeof j !== "object" || j === null) return false;
  const o = j as Record<string, unknown>;
  const pick = o["pick"] as Record<string, unknown> | undefined;
  return (
    o["msg"] === "logo reused" &&
    typeof o["tweetId"] === "string" &&
    Array.isArray(o["query"]) &&
    typeof pick === "object" &&
    pick !== null &&
    typeof pick["chain"] === "string" &&
    typeof pick["logo"] === "string" &&
    (pick["tier"] === "name" || pick["tier"] === "ticker")
  );
}

/** Every reuse hit in a pino JSON log, by tweet id; a later line for the same tweet wins. Other lines are ignored. */
export function reusePicksFromLog(text: string): Map<string, LaunchImage> {
  const out = new Map<string, LaunchImage>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes('"logo reused"')) continue;
    let j: unknown;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isReusedLine(j)) continue;
    const p = j.pick;
    out.set(j.tweetId, {
      mode: "reuse",
      source: "reused",
      reuse: {
        queries: j.query.map(String),
        borrowed: {
          chain: p.chain,
          address: typeof p.address === "string" ? p.address : null,
          name: String(p.name ?? ""),
          symbol: String(p.symbol ?? ""),
          tier: p.tier,
          ticker: typeof p.ticker === "string" ? p.ticker : null,
          athMarketCapUsd: Number(p.ath) || 0,
          holders: Number(p.holders) || 0,
          logoUrl: p.logo,
        },
      },
    });
  }
  return out;
}

/**
 * Fills `image` on successful launch records that have none and a reuse hit on record. Records that already carry
 * an image are left alone, so running it twice changes nothing.
 */
export function backfillImages(
  launches: readonly LaunchRecord[],
  picks: ReadonlyMap<string, LaunchImage>,
): { launches: LaunchRecord[]; filled: LaunchRecord[] } {
  const filled: LaunchRecord[] = [];
  const out = launches.map((l) => {
    if (l.image || l.error) return l;
    const image = picks.get(l.tweetId);
    if (!image) return l;
    const next = { ...l, image };
    filled.push(next);
    return next;
  });
  return { launches: out, filled };
}
