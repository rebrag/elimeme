import { join } from "node:path";
import { z } from "zod";
import { browserFetch } from "../http.js";
import { BROWSER_USER_AGENT } from "../long/constants.js";
import type { Logger } from "../logger.js";
import type { Candidate } from "./claude.js";
import type { BorrowedLogo } from "../dashboard/types.js";
import { live, type Live } from "../config/settings.js";
import { keepsWholeTicker } from "../config/ticker-suffixes.js";
import { candidateIndex } from "../long/factory.js";
import { extensionFor, saveImage, slug, type ImageBytes } from "./images.js";

/**
 * Reuses the logo of an existing coin with the same name, the way a trader would: type the name into gmgn.ai's
 * search bar and copy the picture of the coin that already sold. gmgn re-hosts every launchpad's token image, so
 * one search covers pump.fun, bonk, four.meme, long.xyz and the rest.
 *
 * This is the endpoint the gmgn web app itself calls; it sits behind Cloudflare, which the Chrome-like TLS
 * profile in `browserFetch` passes. If it ever closes, `https://openapi.gmgn.ai/v1/market/search` (X-APIKEY) is
 * the official replacement.
 */
export const GMGN_SEARCH_URL = "https://gmgn.ai/vas/api/v1/search_v3";
const GMGN_REFERER = "https://gmgn.ai/";

/** gmgn's page for one coin; `chain` is gmgn's own id (`sol`, `bsc`, `robinhood`, ...). */
export function gmgnCoinUrl(chain: string, address: string): string {
  return `https://gmgn.ai/${encodeURIComponent(chain)}/token/${encodeURIComponent(address)}`;
}

/** gmgn sends money amounts as decimal strings and counts as numbers; accept both, unparseable becomes 0. */
const numeric = z
  .union([z.number(), z.string()])
  .transform((v) => (Number.isFinite(Number(v)) ? Number(v) : 0))
  .nullish();

export const GmgnCoinSchema = z.object({
  chain: z.string(),
  address: z.string(),
  name: z.string().default(""),
  symbol: z.string().default(""),
  /** gmgn's own copy of the token image, usually `https://gmgn.ai/external-res/<hash>_v2.webp`. */
  logo: z.string().nullish(),
  /** All-time-high market cap in USD. */
  ath_market_cap: numeric,
  /** Current market cap in USD. */
  mcp: numeric,
  holder_count: numeric,
  is_honeypot: z.boolean().nullish(),
  launchpad: z.string().nullish(),
});
export type GmgnCoin = z.infer<typeof GmgnCoinSchema>;

const SearchResponseSchema = z.object({
  code: z.number(),
  message: z.string().optional(),
  reason: z.string().optional(),
  data: z.object({ coins: z.array(z.unknown()).default([]) }).nullish(),
});

/** Lenient: rows that fail the schema are dropped, not fatal. Throws when the envelope itself is not a success. */
export function parseSearch(json: unknown): GmgnCoin[] {
  const env = SearchResponseSchema.parse(json);
  if (env.code !== 0) throw new Error(`gmgn search code ${env.code}: ${env.reason || env.message || "error"}`);
  const coins: GmgnCoin[] = [];
  for (const row of env.data?.coins ?? []) {
    const parsed = GmgnCoinSchema.safeParse(row);
    if (parsed.success) coins.push(parsed.data);
  }
  return coins;
}

// ---- matching and ranking (pure) ----

/** The candidates a search is about: each one's ticker word and name get searched. */
export interface ReuseCandidates {
  candidates: Pick<Candidate, "name" | "ticker">[];
}
/** What a coin is matched against: the candidates, and only the tickers the launch could actually use. */
export interface MatchTarget extends ReuseCandidates {
  /** Tickers free on chain from `tickerCandidates`, in preference order. A match outside this list is no match. */
  free: string[];
}
export type MatchTier = "name" | "ticker";
/**
 * A coin named like one of the candidates, or one whose symbol (or name) is a free ticker's word; either way the
 * launch takes `ticker`, a free ticker of that candidate, so the picture, the name and the ticker agree.
 */
export interface Match {
  tier: MatchTier;
  ticker: string;
  /** Index into the target's candidates. */
  candidate: number;
}
export type RejectReason = "no-match" | "no-logo" | "honeypot" | "below-ath";

export interface Ranked {
  coin: GmgnCoin;
  tier: MatchTier;
  /** The free ticker the launch takes with this coin's logo. */
  ticker: string;
  candidate: number;
  ath: number;
}

const STOPWORDS = new Set(["coin", "token", "the", "a", "of", "on", "sol", "eth", "meme", "official"]);

/** Lowercase, strip diacritics and a leading `$`, non-alphanumerics become spaces, collapsed. */
export function normalizeName(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/^\s*\$/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** `normalizeName` without spaces: "Jensen Huang" and "JensenHuang" compare equal. */
export function compact(s: string): string {
  return normalizeName(s).replace(/ /g, "");
}

export function tokens(s: string): string[] {
  return normalizeName(s)
    .split(" ")
    .filter((t) => t.length > 0 && !STOPWORDS.has(t));
}

/**
 * The one word a ticker stands for, which is what gets searched. A ticker is normally a single word already; when
 * it is the name's words run together ("DIDITAGAIN" for "Did It Again") the longest of those words is used
 * ("again"), unless the ticker ends in a listed exception (`src/config/ticker-suffixes.ts`), which keeps it whole.
 */
export function searchWord(ticker: string, name: string, keepWhole: (t: string) => boolean = keepsWholeTicker): string {
  const t = compact(ticker);
  if (t.length === 0 || keepWhole(t)) return t;
  const words = normalizeName(name)
    .split(" ")
    .filter((w) => w.length > 0);
  for (let i = 0; i < words.length; i++) {
    for (let j = words.length; j > i + 1; j--) {
      if (words.slice(i, j).join("") !== t) continue;
      return words
        .slice(i, j)
        .filter((w) => !STOPWORDS.has(w))
        .reduce((best, w) => (w.length > best.length ? w : best), words.slice(i, j).at(-1) ?? t);
    }
  }
  return t;
}

/** Per candidate in order: its ticker's word, then its name run together, each once. */
export function searchQueries({ candidates }: ReuseCandidates, keepWhole?: (t: string) => boolean): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (q: string) => {
    if (q.length < 3 || seen.has(q)) return;
    seen.add(q);
    out.push(q);
  };
  for (const c of candidates) {
    add(searchWord(c.ticker, c.name, keepWhole));
    add(compact(c.name));
  }
  return out;
}

/** Whether the coin is named like this candidate: same name or symbol, or nesting word sets (see `match`). */
function sameName(name: string, coin: GmgnCoin): boolean {
  const n = compact(name);
  if (n && (compact(coin.name) === n || compact(coin.symbol) === n)) return true;
  const a = tokens(name);
  const b = tokens(coin.name);
  if (a.length === 0 || b.length === 0) return false;
  const [small, large] = a.length <= b.length ? [a, b] : [b, a];
  const largeSet = new Set(large);
  const shared = small.filter((w) => largeSet.has(w)).length;
  return shared === small.length && shared * 2 > large.length;
}

/**
 * `name`   the coin's name or symbol is a candidate's name, or their word sets nest with the smaller side covering
 *          more than half of the larger ("Jensen Huang" ~ "Jensen Huang Coin"); a one-word name needs an exact
 *          match. Counts only when that candidate still has a free ticker, which the launch then takes.
 * `ticker` the coin's symbol or name is the word of one of the free tickers, which the launch then takes so the
 *          picture and the ticker agree. Looser than a same-name coin, so a fallback tier.
 * Candidates are tried in order, so the best candidate's coins win ties within a tier.
 */
export function match(target: MatchTarget, coin: GmgnCoin, keepWhole?: (t: string) => boolean): Match | undefined {
  const tickers = target.candidates.map((c) => c.ticker);
  const owner = new Map<string, number>();
  for (const t of target.free) owner.set(t, candidateIndex(t, tickers));
  for (let i = 0; i < target.candidates.length; i++) {
    const c = target.candidates[i]!;
    if (!sameName(c.name, coin)) continue;
    const ticker = target.free.find((t) => owner.get(t) === i);
    if (ticker !== undefined) return { tier: "name", ticker, candidate: i };
  }
  const cn = compact(coin.name);
  const cs = compact(coin.symbol);
  for (const ticker of target.free) {
    const candidate = owner.get(ticker)!;
    const w = searchWord(ticker, target.candidates[candidate]?.name ?? "", keepWhole);
    if (w.length >= 3 && (cs === w || cn === w)) return { tier: "ticker", ticker, candidate };
  }
  return undefined;
}

export function matchTier(
  target: MatchTarget,
  coin: GmgnCoin,
  keepWhole?: (t: string) => boolean,
): MatchTier | undefined {
  return match(target, coin, keepWhole)?.tier;
}

/** Why a coin is unusable, or undefined when it is eligible. */
export function rejectReason(target: MatchTarget, coin: GmgnCoin, minAth: number): RejectReason | undefined {
  if (match(target, coin) === undefined) return "no-match";
  if (!coin.logo?.trim()) return "no-logo";
  if (coin.is_honeypot === true) return "honeypot";
  if ((coin.ath_market_cap ?? 0) < minAth) return "below-ath";
  return undefined;
}

/** Eligible coins, best first: name matches before ticker matches, then the highest all-time-high market cap. */
export function rankCandidates(target: MatchTarget, coins: GmgnCoin[], minAth: number): Ranked[] {
  const byLogo = new Map<string, Ranked & { index: number }>();
  coins.forEach((coin, index) => {
    if (rejectReason(target, coin, minAth) !== undefined) return;
    const m = match(target, coin) as Match;
    const entry = {
      coin,
      tier: m.tier,
      ticker: m.ticker,
      candidate: m.candidate,
      ath: coin.ath_market_cap ?? 0,
      index,
    };
    const logo = coin.logo!.trim();
    const prev = byLogo.get(logo);
    if (!prev || better(entry, prev) < 0) byLogo.set(logo, entry);
  });
  return [...byLogo.values()]
    .sort(better)
    .map(({ coin, tier, ticker, candidate, ath }) => ({ coin, tier, ticker, candidate, ath }));
}

function better(a: Ranked & { index: number }, b: Ranked & { index: number }): number {
  if (a.tier !== b.tier) return a.tier === "name" ? -1 : 1;
  if (a.ath !== b.ath) return b.ath - a.ath;
  const holders = (b.coin.holder_count ?? 0) - (a.coin.holder_count ?? 0);
  if (holders !== 0) return holders;
  return a.index - b.index;
}

/** The launch record's view of the coin a logo was copied from. */
export function borrowedFrom({ coin, tier, ticker, ath }: Ranked): BorrowedLogo {
  return {
    chain: coin.chain,
    address: coin.address,
    name: coin.name,
    symbol: coin.symbol,
    tier,
    ticker,
    athMarketCapUsd: ath,
    holders: coin.holder_count ?? 0,
    logoUrl: coin.logo!.trim(),
  };
}

// ---- the service ----

/** What a reuse search found, kept for the launch record whether or not a logo came of it. */
export interface ReuseOutcome {
  /** The copied logo; undefined when nothing qualified or the search or download failed. */
  image?: ImageBytes;
  /** The words searched, in order; empty when the search failed before it started. */
  queries: string[];
  /** The coin the logo was copied from; null without `image`. */
  borrowed: BorrowedLogo | null;
}

/** What a reuse search is given: the candidates to search for, and the tickers a match may name. */
export interface ReuseTarget extends ReuseCandidates {
  /**
   * The ticker candidates free on chain, in preference order. Awaited alongside the searches, so the chain check
   * and the gmgn queries overlap. A rejection counts as a miss.
   */
  free: Promise<string[]>;
}

export interface LogoFinder {
  /**
   * The best-selling existing coin's logo for one of the candidates, and what was searched to find it. The
   * borrowed coin names the free ticker the launch must use, so the coin launches as that candidate. Never throws.
   */
  findLogo(target: ReuseTarget, tweetId: string): Promise<ReuseOutcome>;
}

export class GmgnLogoFinder implements LogoFinder {
  constructor(
    private readonly cacheDir: string,
    private readonly log: Logger,
    private readonly minAthMcap: Live<number> = 25_000,
    /** One budget shared by the search and the logo download; both are on the launch critical path. */
    private readonly timeoutMs: Live<number> = 5_000,
    private readonly fetchImpl: typeof fetch = browserFetch,
  ) {}

  /** Reused pictures are kept for the record, like generated ones. */
  reusedPath(tweetId: string, ext: string): string {
    return join(this.cacheDir, "images", "reused", `${slug(tweetId)}.${ext}`);
  }

  async search(query: string, signal?: AbortSignal): Promise<GmgnCoin[]> {
    const res = await this.fetchImpl(`${GMGN_SEARCH_URL}?q=${encodeURIComponent(query)}`, {
      headers: {
        "User-Agent": BROWSER_USER_AGENT,
        Accept: "application/json, text/plain, */*",
        Referer: GMGN_REFERER,
      },
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) throw new Error(`gmgn search ${res.status}`);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new Error("gmgn search returned non-JSON (Cloudflare challenge?)");
    }
    return parseSearch(body);
  }

  async download(logoUrl: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array; mime: string }> {
    const res = await this.fetchImpl(logoUrl, {
      headers: { "User-Agent": BROWSER_USER_AGENT, Accept: "image/webp,image/*,*/*", Referer: GMGN_REFERER },
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) throw new Error(`logo download ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length === 0) throw new Error("logo download returned no bytes");
    const mime = res.headers.get("content-type")?.split(";")[0]?.trim() || "image/webp";
    return { bytes, mime };
  }

  /** Every query for the idea in parallel, merged and deduped by chain and address. A failed query is skipped. */
  async searchAll(idea: ReuseCandidates, signal?: AbortSignal): Promise<{ queries: string[]; coins: GmgnCoin[] }> {
    const queries = searchQueries(idea);
    const results = await Promise.allSettled(queries.map((q) => this.search(q, signal)));
    const failures = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failures.length === results.length && failures[0]) throw failures[0].reason;
    for (const f of failures) this.log.warn({ err: (f.reason as Error).message }, "gmgn query failed; others used");
    const byKey = new Map<string, GmgnCoin>();
    for (const r of results) {
      if (r.status !== "fulfilled") continue;
      for (const c of r.value) {
        const key = `${c.chain}:${c.address.toLowerCase()}`;
        if (!byKey.has(key)) byKey.set(key, c);
      }
    }
    return { queries, coins: [...byKey.values()] };
  }

  async findLogo(target: ReuseTarget, tweetId: string): Promise<ReuseOutcome> {
    const started = Date.now();
    const deadline = started + live(this.timeoutMs);
    const remaining = () => Math.max(1, deadline - Date.now());
    // Known before any request goes out, so a failed search still records what it tried.
    let queries: string[] = [];
    try {
      queries = searchQueries(target);
      // Both awaited at once: the chain check overlaps the searches, and a rejection is handled from the start.
      const [{ coins }, free] = await Promise.all([
        this.searchAll(target, AbortSignal.timeout(remaining())),
        target.free,
      ]);
      const ranked = rankCandidates({ candidates: target.candidates, free }, coins, live(this.minAthMcap));
      const pick = ranked[0];
      const tickers = target.candidates.map((c) => c.ticker);
      if (!pick) {
        this.log.info(
          { tweetId, query: queries, tickers, free, candidates: coins.length, ms: Date.now() - started },
          "no reusable logo",
        );
        return { queries, borrowed: null };
      }
      const borrowed = borrowedFrom(pick);
      const { bytes, mime } = await this.download(borrowed.logoUrl, AbortSignal.timeout(remaining()));
      const ext = extensionFor(mime);
      try {
        await saveImage(this.reusedPath(tweetId, ext), bytes);
      } catch (err) {
        this.log.warn({ tweetId, err: (err as Error).message }, "could not keep a copy of the reused logo");
      }
      this.log.info(
        {
          tweetId,
          query: queries,
          tickers,
          free,
          candidates: coins.length,
          eligible: ranked.length,
          pick: {
            chain: borrowed.chain,
            address: borrowed.address,
            name: borrowed.name,
            symbol: borrowed.symbol,
            tier: borrowed.tier,
            ticker: borrowed.ticker,
            ath: borrowed.athMarketCapUsd,
            holders: borrowed.holders,
            logo: borrowed.logoUrl,
          },
          bytes: bytes.length,
          ms: Date.now() - started,
        },
        "logo reused",
      );
      return { image: { bytes, mime, filename: `${slug(tweetId)}.${ext}`, source: "reused" }, queries, borrowed };
    } catch (err) {
      this.log.warn(
        { tweetId, query: queries, err: (err as Error).message, ms: Date.now() - started },
        "logo reuse failed",
      );
      return { queries, borrowed: null };
    }
  }
}
