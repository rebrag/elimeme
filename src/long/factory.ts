import type { Address, PublicClient } from "viem";
import { LAUNCH_FACTORY_ABI, LAUNCH_FACTORY_ADDRESS, TICKER_MAX_LEN, TICKER_REGEX } from "./constants.js";

export interface TickerRecord {
  token: Address;
  deployedAt: number;
  reservedUntil: number;
}

export function normalizeTicker(input: string): string | undefined {
  const t = input
    .trim()
    .toUpperCase()
    .replace(/[^A-Z]/g, "");
  return TICKER_REGEX.test(t) ? t : undefined;
}

export interface TickerReader {
  availability(tickers: string[]): Promise<Map<string, boolean>>;
}

export class LaunchFactory implements TickerReader {
  constructor(
    private readonly client: PublicClient,
    private readonly address: Address = LAUNCH_FACTORY_ADDRESS,
  ) {}

  async isTickerAvailable(ticker: string): Promise<boolean> {
    return this.client.readContract({
      address: this.address,
      abi: LAUNCH_FACTORY_ABI,
      functionName: "isTickerAvailable",
      args: [ticker],
    });
  }

  async getTickerRecord(ticker: string): Promise<TickerRecord> {
    const r = await this.client.readContract({
      address: this.address,
      abi: LAUNCH_FACTORY_ABI,
      functionName: "getTickerRecord",
      args: [ticker],
    });
    return { token: r.token, deployedAt: Number(r.deployedAt), reservedUntil: Number(r.reservedUntil) };
  }

  /** One multicall for a batch of candidates. */
  async availability(tickers: string[]): Promise<Map<string, boolean>> {
    if (tickers.length === 0) return new Map();
    const results = await this.client.multicall({
      contracts: tickers.map((t) => ({
        address: this.address,
        abi: LAUNCH_FACTORY_ABI,
        functionName: "isTickerAvailable" as const,
        args: [t] as const,
      })),
      allowFailure: true,
    });
    const out = new Map<string, boolean>();
    tickers.forEach((t, i) => {
      const r = results[i];
      out.set(t, r?.status === "success" ? Boolean(r.result) : false);
    });
    return out;
  }
}

/** Appended to a candidate's ticker when the word itself is taken, longest first so `candidateIndex` is exact. */
export const FREE_TICKER_SUFFIXES = ["X", "XX", "XXX", "IO", "AI", "COIN"] as const;

/**
 * Ordered candidate list: every candidate's ticker in the order given, then each with the short suffixes in the
 * same order, so any candidate can still launch when its word is taken. Invalid tickers are dropped, duplicates
 * removed, length capped at 15.
 */
export function tickerCandidates(tickers: string[]): string[] {
  const out: string[] = [];
  const push = (raw: string) => {
    const t = normalizeTicker(raw);
    if (t && !out.includes(t)) out.push(t);
  };
  for (const t of tickers) push(t);
  const bases = [...out];
  for (const base of bases) {
    for (const suffix of FREE_TICKER_SUFFIXES) push((base + suffix).slice(0, TICKER_MAX_LEN));
  }
  return out;
}

/**
 * Which of the candidates a ticker from `tickerCandidates` belongs to: the exact one, else the one it is a suffixed
 * form of (the longest base wins, so PINKX with PINK and PINKX both offered is PINKX's own). Falls back to the
 * first candidate, which only a ticker from outside the list could reach.
 */
export function candidateIndex(ticker: string, tickers: string[]): number {
  const normalized = tickers.map((t) => normalizeTicker(t));
  const exact = normalized.indexOf(ticker);
  if (exact >= 0) return exact;
  let best = -1;
  let bestLength = 0;
  normalized.forEach((base, i) => {
    if (!base || base.length <= bestLength || !ticker.startsWith(base)) return;
    const suffix = ticker.slice(base.length);
    const suffixed = FREE_TICKER_SUFFIXES.some((s) => (base + s).slice(0, TICKER_MAX_LEN) === base + suffix);
    if (suffixed) {
      best = i;
      bestLength = base.length;
    }
  });
  return best >= 0 ? best : 0;
}

export interface FreeTickers {
  /** Every candidate in preference order, whether free or not. */
  candidates: string[];
  /** The candidates the chain reports free, in the same order; never empty. */
  free: [string, ...string[]];
}

/**
 * Which ticker candidates are free on chain, in one multicall. The launch takes `free[0]` unless a borrowed logo
 * names another free candidate. Throws when nothing is valid or nothing is free.
 */
export async function freeTickers(reader: TickerReader, tickers: string[]): Promise<FreeTickers> {
  const candidates = tickerCandidates(tickers);
  if (candidates.length === 0) throw new Error(`no valid ticker candidates from ${tickers.join(", ")}`);
  const avail = await reader.availability(candidates);
  const [first, ...rest] = candidates.filter((c) => avail.get(c));
  if (first === undefined) throw new Error(`all ticker candidates taken or reserved: ${candidates.join(", ")}`);
  return { candidates, free: [first, ...rest] };
}
