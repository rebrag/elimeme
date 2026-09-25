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

/**
 * Ordered candidate list: primary, alternates, then primary with short suffixes.
 * Invalid tickers are dropped; duplicates removed; length capped at 15.
 */
export function tickerCandidates(primary: string, alternates: string[]): string[] {
  const out: string[] = [];
  const push = (raw: string) => {
    const t = normalizeTicker(raw);
    if (t && !out.includes(t)) out.push(t);
  };
  push(primary);
  for (const a of alternates) push(a);
  const base = normalizeTicker(primary) ?? out[0];
  if (base) {
    for (const suffix of ["X", "XX", "XXX", "IO", "AI", "COIN"]) {
      push((base + suffix).slice(0, TICKER_MAX_LEN));
    }
  }
  return out;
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
export async function freeTickers(reader: TickerReader, primary: string, alternates: string[]): Promise<FreeTickers> {
  const candidates = tickerCandidates(primary, alternates);
  if (candidates.length === 0) {
    throw new Error(`no valid ticker candidates from "${primary}" / ${alternates.join(",")}`);
  }
  const avail = await reader.availability(candidates);
  const [first, ...rest] = candidates.filter((c) => avail.get(c));
  if (first === undefined) throw new Error(`all ticker candidates taken or reserved: ${candidates.join(", ")}`);
  return { candidates, free: [first, ...rest] };
}
