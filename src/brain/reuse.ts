import { join } from "node:path";
import { z } from "zod";
import { browserFetch } from "../http.js";
import { BROWSER_USER_AGENT } from "../long/constants.js";
import type { Logger } from "../logger.js";
import type { CoinIdea } from "./claude.js";
import { live, type Live } from "../config/settings.js";
import { keepsWholeTicker } from "../config/ticker-suffixes.js";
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
export const GMGN_REFERER = "https://gmgn.ai/";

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

export type NameLike = Pick<CoinIdea, "name" | "ticker"> & { alternates?: string[] | undefined };
export type MatchTier = "name" | "ticker";
export type RejectReason = "no-match" | "no-logo" | "honeypot" | "below-ath";

export interface Ranked {
  coin: GmgnCoin;
  tier: MatchTier;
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

/** The ticker's word first, then the whole name run together, then the alternates' words, each once. */
export function searchQueries(idea: NameLike, keepWhole?: (t: string) => boolean): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (q: string) => {
    if (q.length < 3 || seen.has(q)) return;
    seen.add(q);
    out.push(q);
  };
  add(searchWord(idea.ticker, idea.name, keepWhole));
  add(compact(idea.name));
  for (const alt of idea.alternates ?? []) add(searchWord(alt, idea.name, keepWhole));
  return out;
}

/**
 * `name`   the coin's name or symbol is the idea's name, or their word sets nest with the smaller side covering
 *          more than half of the larger ("Jensen Huang" ~ "Jensen Huang Coin"); a one-word name needs an exact match.
 * `ticker` the coin's symbol or name is the ticker's word (or an alternate's). What was actually searched, but
 *          looser than a same-name coin, so a fallback tier.
 */
export function matchTier(idea: NameLike, coin: GmgnCoin, keepWhole?: (t: string) => boolean): MatchTier | undefined {
  const n = compact(idea.name);
  const cn = compact(coin.name);
  const cs = compact(coin.symbol);
  if (n && (cn === n || cs === n)) return "name";
  const a = tokens(idea.name);
  const b = tokens(coin.name);
  if (a.length > 0 && b.length > 0) {
    const [small, large] = a.length <= b.length ? [a, b] : [b, a];
    const largeSet = new Set(large);
    const shared = small.filter((w) => largeSet.has(w)).length;
    if (shared === small.length && shared * 2 > large.length) return "name";
  }
  for (const handle of [idea.ticker, ...(idea.alternates ?? [])]) {
    const w = searchWord(handle, idea.name, keepWhole);
    if (w.length >= 3 && (cs === w || cn === w)) return "ticker";
  }
  return undefined;
}

/** Why a coin is unusable, or undefined when it is eligible. */
export function rejectReason(idea: NameLike, coin: GmgnCoin, minAth: number): RejectReason | undefined {
  if (matchTier(idea, coin) === undefined) return "no-match";
  if (!coin.logo?.trim()) return "no-logo";
  if (coin.is_honeypot === true) return "honeypot";
  if ((coin.ath_market_cap ?? 0) < minAth) return "below-ath";
  return undefined;
}

/** Eligible coins, best first: name matches before ticker matches, then the highest all-time-high market cap. */
export function rankCandidates(idea: NameLike, coins: GmgnCoin[], minAth: number): Ranked[] {
  const byLogo = new Map<string, Ranked & { index: number }>();
  coins.forEach((coin, index) => {
    if (rejectReason(idea, coin, minAth) !== undefined) return;
    const tier = matchTier(idea, coin) as MatchTier;
    const entry = { coin, tier, ath: coin.ath_market_cap ?? 0, index };
    const logo = coin.logo!.trim();
    const prev = byLogo.get(logo);
    if (!prev || better(entry, prev) < 0) byLogo.set(logo, entry);
  });
  return [...byLogo.values()].sort(better).map(({ coin, tier, ath }) => ({ coin, tier, ath }));
}

function better(a: Ranked & { index: number }, b: Ranked & { index: number }): number {
  if (a.tier !== b.tier) return a.tier === "name" ? -1 : 1;
  if (a.ath !== b.ath) return b.ath - a.ath;
  const holders = (b.coin.holder_count ?? 0) - (a.coin.holder_count ?? 0);
  if (holders !== 0) return holders;
  return a.index - b.index;
}

// ---- the service ----

/** The existing coin whose logo a reuse launch copies: enough to show it and to say why it was the pick. */
export interface ReuseMatch {
  chain: string;
  address: string;
  name: string;
  symbol: string;
  /** gmgn's copy of the coin's logo. */
  logoUrl: string;
  tier: MatchTier;
  athMarketCap: number;
  holders: number;
}

export function toMatch({ coin, tier, ath }: Ranked): ReuseMatch {
  return {
    chain: coin.chain,
    address: coin.address,
    name: coin.name,
    symbol: coin.symbol,
    logoUrl: coin.logo!.trim(),
    tier,
    athMarketCap: ath,
    holders: coin.holder_count ?? 0,
  };
}

export interface LogoFinder {
  /** The best-selling existing coin's logo for this idea, or undefined when nothing qualifies. Never throws. */
  findLogo(idea: CoinIdea, tweetId: string): Promise<ImageBytes | undefined>;
  /**
   * The coin `findLogo` would copy from, without downloading its logo; undefined when nothing qualifies or the
   * search failed. For the record of a launch that stopped before the picture. Never throws.
   */
  findMatch(idea: CoinIdea, tweetId: string): Promise<ReuseMatch | undefined>;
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
  async searchAll(idea: NameLike, signal?: AbortSignal): Promise<{ queries: string[]; coins: GmgnCoin[] }> {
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

  /** Searches and ranks under `deadline`; the log line says what was searched even when it fails. */
  private async pick(
    idea: CoinIdea,
    tweetId: string,
    remaining: () => number,
    started: number,
  ): Promise<{ pick: Ranked | undefined; query: string[]; candidates: number; eligible: number }> {
    const { queries, coins } = await this.searchAll(idea, AbortSignal.timeout(remaining()));
    const ranked = rankCandidates(idea, coins, live(this.minAthMcap));
    const pick = ranked[0];
    if (!pick) {
      this.log.info(
        { tweetId, query: queries, candidates: coins.length, ms: Date.now() - started },
        "no reusable logo",
      );
    }
    return { pick, query: queries, candidates: coins.length, eligible: ranked.length };
  }

  async findMatch(idea: CoinIdea, tweetId: string): Promise<ReuseMatch | undefined> {
    const started = Date.now();
    const deadline = started + live(this.timeoutMs);
    const remaining = () => Math.max(1, deadline - Date.now());
    try {
      const { pick, query, candidates, eligible } = await this.pick(idea, tweetId, remaining, started);
      if (!pick) return undefined;
      const match = toMatch(pick);
      this.log.info({ tweetId, query, candidates, eligible, pick: match, ms: Date.now() - started }, "logo match");
      return match;
    } catch (err) {
      this.log.warn({ tweetId, err: (err as Error).message, ms: Date.now() - started }, "logo match failed");
      return undefined;
    }
  }

  async findLogo(idea: CoinIdea, tweetId: string): Promise<ImageBytes | undefined> {
    const started = Date.now();
    const deadline = started + live(this.timeoutMs);
    const remaining = () => Math.max(1, deadline - Date.now());
    let query: string[] = [idea.name];
    try {
      const found = await this.pick(idea, tweetId, remaining, started);
      query = found.query;
      const { pick } = found;
      if (!pick) return undefined;
      const logo = pick.coin.logo!.trim();
      const { bytes, mime } = await this.download(logo, AbortSignal.timeout(remaining()));
      const ext = extensionFor(mime);
      try {
        await saveImage(this.reusedPath(tweetId, ext), bytes);
      } catch (err) {
        this.log.warn({ tweetId, err: (err as Error).message }, "could not keep a copy of the reused logo");
      }
      this.log.info(
        {
          tweetId,
          query,
          candidates: found.candidates,
          eligible: found.eligible,
          pick: {
            chain: pick.coin.chain,
            name: pick.coin.name,
            symbol: pick.coin.symbol,
            tier: pick.tier,
            ath: pick.ath,
            holders: pick.coin.holder_count ?? 0,
            logo,
          },
          bytes: bytes.length,
          ms: Date.now() - started,
        },
        "logo reused",
      );
      return { bytes, mime, filename: `${slug(tweetId)}.${ext}`, source: "reused" };
    } catch (err) {
      this.log.warn({ tweetId, query, err: (err as Error).message, ms: Date.now() - started }, "logo reuse failed");
      return undefined;
    }
  }
}
