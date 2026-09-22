import { stat } from "node:fs/promises";
import { getAddress, isAddress, zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import type { Pair } from "../config/pairs.js";
import type { Logger } from "../logger.js";
import type { LongApi } from "../long/api.js";
import { activePool, type BuilderFees, type LongAsset } from "../long/assets.js";
import { longTokenImageUrl, longTokenUrl, ROBINHOOD_EXPLORER_URL } from "../long/constants.js";
import { ERC20_ABI } from "../long/fees.js";
import { readState, stateFile, type LaunchRecord, type RefusalRecord } from "../store/state.js";
import { refusedImagePath, tokenImagePath } from "./images.js";
import { gasWeiOf, numeraireUsd, sumBig, summarize, unitsToNumber, usdFromScaled } from "./pnl.js";
import type { EthUsdSource } from "./prices.js";
import type { ChainLaunch, DashboardStore } from "./store.js";
import type {
  FeesView,
  HoldingsView,
  MarketView,
  NumeraireHolding,
  Portfolio,
  RefusedIdeaView,
  TokenView,
  TweetView,
} from "./types.js";
import type { ParentFetcher } from "../feed/parent.js";

export interface PortfolioDeps {
  publicClient: PublicClient;
  wallet: Address;
  api: LongApi;
  stateDir: string;
  store: DashboardStore;
  prices: EthUsdSource;
  pairs: Pair[];
  /** Looks up trigger tweets (text, author, pictures); the bot's syndication fetcher in production. */
  tweets: ParentFetcher;
  /** Every launch this wallet sent, read off the chain; the `ChainLaunchScanner` in production. */
  chainLaunches: ChainLaunchSource;
  log: Logger;
}

export interface ChainLaunchSource {
  launches(mode: "serve" | "revalidate"): Promise<ChainLaunch[]>;
}

/** The trigger tweet's id: from the URL the feed gave us, else the raw id (dry runs use synthetic ids). */
export function tweetIdFromLaunch(launch: Pick<LaunchRecord, "tweetUrl" | "tweetId">): string | null {
  const fromUrl = /\/status\/(\d+)/.exec(launch.tweetUrl)?.[1];
  if (fromUrl) return fromUrl;
  return /^\d+$/.test(launch.tweetId) ? launch.tweetId : null;
}

interface Cached<T> {
  at: number;
  value: T;
}

/**
 * One long.xyz figure for one token: the last value fetched, when, the last refresh failure, and the refresh in
 * flight. A figure once fetched is always served; a stale one is refreshed in the background.
 */
interface Figure<T> {
  value: T | undefined;
  at: number;
  /** Set when something (a claim, a swap) made the value out of date before its interval ran out. */
  stale: boolean;
  error: string | null;
  errorAt: number;
  refreshing: Promise<void> | undefined;
}

/** A figure as a build sees it: a value (maybe with a warning), a failure, or nothing yet while its first fetch runs. */
type Settled<T> =
  | { ok: true; value: T; warning: string | null }
  | { ok: false; error: string; pending: false }
  | { ok: false; error: string; pending: true };

const PORTFOLIO_TTL_MS = 10_000;
/** A figure whose refresh failed is not asked for again this soon, unless a caller insists. */
const FIGURE_ERROR_HOLD_MS = 30_000;

/**
 * How often a token's long.xyz figures (market data, fee balances) are refreshed, by how long ago it launched.
 * A pool trades in its first hours and rarely after, and long.xyz rate-limits the IP, so the tail is polled
 * slowly; the Refresh button is what forces everything at once.
 */
export function refreshIntervalMs(launchedAt: string, now: number): number {
  const age = now - Date.parse(launchedAt);
  if (!(age >= 0)) return 30_000;
  if (age < 6 * 60 * 60_000) return 30_000;
  if (age < 3 * 24 * 60 * 60_000) return 5 * 60_000;
  return 30 * 60_000;
}
/** A tweet X would not serve (deleted, protected, outage) is retried this often. */
const TWEET_RETRY_MS = 10 * 60_000;
const CONCURRENCY = 4;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * How a build treats each token's long.xyz figures:
 *   serve       what is cached, refreshed in the background once past its interval (the page's polling)
 *   revalidate  what is cached, with a refresh started now whatever its age (the Refresh button)
 *   await       refreshed before answering (one token after a claim)
 */
type Mode = "serve" | "revalidate" | "await";
type Modes = (address: string) => Mode;
const SERVE: Modes = () => "serve";
const REVALIDATE: Modes = () => "revalidate";

/** `Promise.all` with at most `limit` tasks in flight, preserving order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T);
    }
  });
  await Promise.all(workers);
  return results;
}

/** A refusal's id in the dashboard: tweet id plus rule id, since a tweet is judged at most once per rule. */
export function refusalId(r: Pick<RefusalRecord, "tweetId" | "ruleId">): string {
  return `${r.tweetId}:${r.ruleId}`;
}

/**
 * A launch the dashboard tracks, in the bot's record shape. One found only on chain has no tweet, rule or verdict
 * on record, and carries its pair as the factory recorded it.
 */
export type TrackedLaunch =
  (LaunchRecord & { origin: "bot" }) | (LaunchRecord & { origin: "chain"; pair: TokenView["pair"] });

/** A launch read off the chain, in the shape of a bot record that has nothing but the token. */
function fromChain(c: ChainLaunch): TrackedLaunch {
  return {
    origin: "chain",
    pair: {
      symbol: c.numeraire.symbol,
      name: c.numeraire.name,
      address: getAddress(c.numeraire.address),
      decimals: c.numeraire.decimals,
    },
    tweetId: "",
    tweetUrl: "",
    handle: "",
    ruleId: "",
    pairSymbol: c.numeraire.symbol,
    name: c.name,
    ticker: c.ticker,
    dryRun: false,
    txHash: c.txHash,
    tokenAddress: getAddress(c.token),
    startedAt: c.launchedAt,
    finishedAt: c.launchedAt,
    elapsedMs: 0,
    error: null,
  };
}

/**
 * The launches that produced a real token, one per token address, newest first: the bot's log (latest record
 * wins), then every launch the chain shows this wallet sent that the log does not have.
 */
export function liveLaunches(launches: readonly LaunchRecord[], chain: readonly ChainLaunch[] = []): TrackedLaunch[] {
  const byToken = new Map<string, TrackedLaunch>();
  for (const l of launches) {
    if (l.dryRun || l.error || !l.tokenAddress || !isAddress(l.tokenAddress)) continue;
    byToken.set(l.tokenAddress.toLowerCase(), { ...l, origin: "bot" });
  }
  for (const c of chain) {
    if (!byToken.has(c.token.toLowerCase())) byToken.set(c.token.toLowerCase(), fromChain(c));
  }
  return [...byToken.values()].sort((a, b) => b.finishedAt.localeCompare(a.finishedAt));
}

/** A post link on x.com or twitter.com: the author's handle and the post id. */
const TWEET_URL = /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/;

/**
 * A chain-found launch's trigger tweet, taken from the X link in its token metadata (j7tracker and this bot both
 * put the post there); the launch unchanged when it already has one or the metadata links no post.
 */
export function withMetadataTweet(launch: TrackedLaunch, asset: LongAsset | null): TrackedLaunch {
  if (launch.origin !== "chain" || launch.tweetUrl || !asset) return launch;
  const links = activePool(asset)?.base_token?.token_uri_data?.social_links ?? [];
  for (const link of links) {
    const m = TWEET_URL.exec(link.url);
    if (link.label.toLowerCase() === "x" && m) {
      return { ...launch, tweetUrl: link.url, tweetId: m[2] as string, handle: m[1] as string };
    }
  }
  return launch;
}

export interface KnownAsset {
  address: Address;
  symbol: string;
  decimals: number;
  /** A coin the bot launched, or a stock token it launched against. */
  kind: "token" | "numeraire";
}

interface TokenSources {
  launch: TrackedLaunch;
  address: Address;
  pair: TokenView["pair"];
  asset: Settled<LongAsset | null>;
  fees: Settled<BuilderFees>;
  tweet: TweetView | null;
}

/**
 * Joins the bot's launch log, plus the launches the chain shows this wallet sent from elsewhere, with long.xyz
 * market data, creator-fee balances, on-chain balances and gas receipts into the `Portfolio` the UI renders. Every external source is fetched independently and cached, so one flaky
 * upstream degrades a field instead of the page.
 */
export class PortfolioService {
  private readonly assetCache = new Map<string, Figure<LongAsset | null>>();
  private readonly feesCache = new Map<string, Figure<BuilderFees>>();
  private portfolio: Cached<Portfolio> | undefined;
  private inflight: Promise<Portfolio> | undefined;
  private stateCache: { mtimeMs: number; launches: LaunchRecord[]; refusals: RefusalRecord[] } | undefined;
  /** Tweet ids X refused, with the time of the last attempt. */
  private readonly tweetMisses = new Map<string, number>();

  constructor(private readonly d: PortfolioDeps) {}

  get wallet(): Address {
    return this.d.wallet;
  }

  /** The bot's launch log and its refusals, re-read only when state.json changed on disk. */
  private async state(): Promise<{ launches: LaunchRecord[]; refusals: RefusalRecord[] }> {
    let mtimeMs = -1;
    try {
      mtimeMs = (await stat(stateFile(this.d.stateDir))).mtimeMs;
    } catch {
      /* missing file reads as empty below */
    }
    if (this.stateCache && this.stateCache.mtimeMs === mtimeMs) return this.stateCache;
    const state = await readState(this.d.stateDir);
    this.stateCache = { mtimeMs, launches: [...state.launches], refusals: [...state.refusals] };
    return this.stateCache;
  }

  async launches(): Promise<LaunchRecord[]> {
    return (await this.state()).launches;
  }

  /** Ideas the judge refused, newest first. */
  async refusals(): Promise<RefusalRecord[]> {
    return [...(await this.state()).refusals].reverse();
  }

  /** Where gmgn hosts the logo a refused idea would have copied; undefined for unknown ids and ideas without one. */
  async refusedImageSource(id: string): Promise<string | undefined> {
    return (await this.refusals()).find((r) => refusalId(r) === id)?.reuse?.logoUrl;
  }

  async liveLaunches(chainMode: "serve" | "revalidate" = "serve"): Promise<TrackedLaunch[]> {
    const [launches, chain] = await Promise.all([this.launches(), this.d.chainLaunches.launches(chainMode)]);
    return liveLaunches(launches, chain);
  }

  async findLaunch(token: string): Promise<TrackedLaunch | undefined> {
    if (!isAddress(token)) return undefined;
    const t = token.toLowerCase();
    return (await this.liveLaunches()).find((l) => l.tokenAddress?.toLowerCase() === t);
  }

  /**
   * Where long.xyz hosts the token's logo, for the image proxy to fetch from. Undefined for tokens this wallet did
   * not launch. The asset record names the exact file; without one (lookup failed, asset not indexed yet) the
   * conventional `.png` location is the best guess.
   */
  async imageSource(token: string): Promise<string | undefined> {
    const launch = await this.findLaunch(token);
    if (!launch) return undefined;
    const address = getAddress(token);
    const looked = await this.asset(launch, address, "serve");
    if (!looked.ok) {
      this.d.log.debug({ token: address, err: looked.error }, "asset lookup for image source failed");
    }
    const asset = looked.ok ? looked.value : null;
    const base = asset ? activePool(asset)?.base_token : null;
    return base?.token_image_public_url ?? longTokenImageUrl(address);
  }

  /**
   * Every ERC-20 the wallet can end up holding from its launches: each launched token and each pair it was launched
   * against. Fee claims pay out in exactly these, so they are the assets the dashboard will sell.
   */
  async knownAssets(): Promise<Map<string, KnownAsset>> {
    const out = new Map<string, KnownAsset>();
    for (const launch of await this.liveLaunches()) {
      const token = getAddress(launch.tokenAddress as string);
      const asset = this.assetCache.get(token.toLowerCase())?.value ?? null;
      const symbol = launch.ticker || asset?.auction_pool?.base_token?.token_symbol || "?";
      out.set(token.toLowerCase(), { address: token, symbol, decimals: 18, kind: "token" });
      const pair = this.pairFor(launch, asset);
      if (pair.address !== zeroAddress && !out.has(pair.address.toLowerCase())) {
        out.set(pair.address.toLowerCase(), {
          address: pair.address,
          symbol: pair.symbol,
          decimals: pair.decimals,
          kind: "numeraire",
        });
      }
    }
    return out;
  }

  /** Drops cached long.xyz data for one token (or all) so the next request hits upstream. */
  /**
   * Something changed: the next read rebuilds the portfolio (balances are re-read every build). With a token,
   * its long.xyz figures are due for a refresh too; without one they stay on their schedule, since a swap or a
   * claim moves balances, not what long.xyz reports for every pool.
   */
  invalidate(token?: string): void {
    this.portfolio = undefined;
    if (!token) return;
    for (const cache of [this.assetCache, this.feesCache]) {
      const figure = cache.get(token.toLowerCase());
      if (figure) {
        figure.stale = true;
        figure.errorAt = 0;
      }
    }
  }

  /**
   * The portfolio, answered from the figures on hand: long.xyz is asked in the background, at the pacer's rate,
   * for figures that are missing or past their interval, and the answer says how many are still on their way.
   * `fresh` starts a refresh of every figure now; it does not wait for them.
   */
  async getPortfolio(fresh = false): Promise<Portfolio> {
    if (!fresh && this.portfolio && Date.now() - this.portfolio.at < PORTFOLIO_TTL_MS) return this.portfolio.value;
    return this.rebuild(fresh ? REVALIDATE : SERVE);
  }

  /** One token with its long.xyz figures refreshed first; everything else comes from cache. */
  async getToken(token: string): Promise<TokenView | undefined> {
    const launch = await this.findLaunch(token);
    if (!launch) return undefined;
    const key = token.toLowerCase();
    const portfolio = await this.rebuild((address) => (address.toLowerCase() === key ? "await" : "serve"));
    return portfolio.tokens.find((t) => t.address.toLowerCase() === key);
  }

  /** Builds are not run concurrently: a build already in flight answers a plain read. */
  private rebuild(modes: Modes): Promise<Portfolio> {
    if (this.inflight && modes === SERVE) return this.inflight;
    const run = (this.inflight ?? Promise.resolve()).then(() => this.build(modes));
    this.inflight = run
      .then((value) => {
        this.portfolio = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        if (this.inflight === tracked) this.inflight = undefined;
      });
    const tracked = this.inflight;
    return tracked;
  }

  private pairFor(launch: TrackedLaunch, asset: LongAsset | null): TokenView["pair"] {
    if (launch.origin === "chain") return launch.pair;
    const known = this.d.pairs.find((p) => p.symbol === launch.pairSymbol);
    if (known)
      return { symbol: known.symbol, name: known.name, address: getAddress(known.address), decimals: known.decimals };
    const numeraire = asset?.asset_numeraire_address;
    return {
      symbol: launch.pairSymbol,
      name: launch.pairSymbol,
      address: numeraire && isAddress(numeraire) ? getAddress(numeraire) : zeroAddress,
      decimals: 18,
    };
  }

  /**
   * One long.xyz figure, stale-while-revalidate: a value already fetched is answered at once and refreshed in the
   * background when it is older than `ttlMs` (or at once under `revalidate`); a value never fetched is reported
   * as pending while its fetch runs, unless the mode is `await`. A refresh that failed leaves the old value in
   * place with a warning, and is not retried for a while.
   */
  private async figure<T>(
    cache: Map<string, Figure<T>>,
    key: string,
    ttlMs: number,
    fetcher: () => Promise<T>,
    mode: Mode,
  ): Promise<Settled<T>> {
    let figure = cache.get(key);
    if (!figure) {
      figure = { value: undefined, at: 0, stale: false, error: null, errorAt: 0, refreshing: undefined };
      cache.set(key, figure);
    }
    const f = figure;
    const now = Date.now();
    const refresh = (): Promise<void> => {
      f.refreshing ??= fetcher()
        .then(
          (value) => {
            f.value = value;
            f.at = Date.now();
            f.stale = false;
            f.error = null;
          },
          (err: unknown) => {
            f.error = message(err);
            f.errorAt = Date.now();
          },
        )
        .finally(() => {
          f.refreshing = undefined;
        });
      return f.refreshing;
    };
    const failedRecently = f.error !== null && now - f.errorAt < FIGURE_ERROR_HOLD_MS;
    if (mode === "await") {
      await refresh();
    } else if (mode === "revalidate" || f.value === undefined || f.stale || now - f.at >= ttlMs) {
      if (!failedRecently || mode === "revalidate") void refresh();
    }
    if (f.value === undefined) {
      if (f.refreshing) return { ok: false, error: "loading", pending: true };
      return { ok: false, error: f.error ?? "unavailable", pending: false };
    }
    // A successful refresh clears the error, so one still set means the latest refresh failed. (Comparing errorAt
    // with at instead would miss a failure landing in the same millisecond as the fetch before it.)
    const warning =
      f.error !== null
        ? `showing figures from ${Math.round((now - f.at) / 60_000)} min ago; the last refresh failed: ${f.error}`
        : null;
    return { ok: true, value: f.value, warning };
  }

  private asset(launch: TrackedLaunch, address: Address, mode: Mode): Promise<Settled<LongAsset | null>> {
    const ttl = refreshIntervalMs(launch.finishedAt, Date.now());
    return this.figure(this.assetCache, address.toLowerCase(), ttl, () => this.d.api.getAssetDetails(address), mode);
  }

  private fees(launch: TrackedLaunch, address: Address, mode: Mode): Promise<Settled<BuilderFees>> {
    const ttl = refreshIntervalMs(launch.finishedAt, Date.now());
    return this.figure(
      this.feesCache,
      address.toLowerCase(),
      ttl,
      () => this.d.api.getBuilderFees(address, this.d.wallet),
      mode,
    );
  }

  /** How many tokens have a long.xyz figure on its way right now. */
  private refreshingCount(addresses: string[]): number {
    let n = 0;
    for (const address of addresses) {
      const key = address.toLowerCase();
      if (this.assetCache.get(key)?.refreshing || this.feesCache.get(key)?.refreshing) n += 1;
    }
    return n;
  }

  /** The trigger tweet, from the store or X (then stored for good); null when X will not serve it. */
  private async tweet(launch: Pick<LaunchRecord, "tweetUrl" | "tweetId">): Promise<TweetView | null> {
    const id = tweetIdFromLaunch(launch);
    if (!id) return null;
    const cached = this.d.store.getTweet(id);
    if (cached) return cached;
    const lastMiss = this.tweetMisses.get(id);
    if (lastMiss !== undefined && Date.now() - lastMiss < TWEET_RETRY_MS) return null;
    const tweet = await this.d.tweets.fetch(id);
    if (!tweet) {
      this.tweetMisses.set(id, Date.now());
      return null;
    }
    this.tweetMisses.delete(id);
    return this.d.store.putTweet({
      id: tweet.id,
      url: tweet.url,
      text: tweet.text,
      authorName: tweet.authorName,
      authorHandle: tweet.authorHandle,
      avatarUrl: tweet.avatarUrl ?? null,
      createdAt: tweet.createdAt ?? null,
      mediaUrls: tweet.mediaUrls,
    });
  }

  /** Gas paid for a transaction, from the store or the chain (then stored for good). */
  private async gasWei(txHash: string | null): Promise<bigint | null> {
    if (!txHash) return null;
    const cached = this.d.store.getReceipt(txHash);
    if (cached) return BigInt(cached.gasWei);
    try {
      const receipt = await this.d.publicClient.getTransactionReceipt({ hash: txHash as Hex });
      const gas = gasWeiOf(receipt);
      this.d.store.putReceipt(txHash, {
        gasUsed: receipt.gasUsed.toString(),
        effectiveGasPrice: receipt.effectiveGasPrice.toString(),
        gasWei: gas.toString(),
        status: receipt.status,
        blockNumber: receipt.blockNumber.toString(),
      });
      return gas;
    } catch (err) {
      this.d.log.warn({ err: (err as Error).message, txHash }, "receipt lookup failed");
      return null;
    }
  }

  private async balances(addresses: Address[]): Promise<Map<string, bigint>> {
    const out = new Map<string, bigint>();
    if (addresses.length === 0) return out;
    const results = await this.d.publicClient.multicall({
      contracts: addresses.map((address) => ({
        address,
        abi: ERC20_ABI,
        functionName: "balanceOf" as const,
        args: [this.d.wallet] as const,
      })),
      allowFailure: true,
    });
    results.forEach((r, i) => {
      const address = addresses[i];
      if (address && r.status === "success") out.set(address.toLowerCase(), r.result);
    });
    return out;
  }

  /**
   * A refused idea as the card shows it. The tweet comes from X like a launch's does, but a refusal is kept for
   * reviewing the judge, so when X will not serve the post the text the judge read stands in for it.
   */
  private async refusedView(r: RefusalRecord): Promise<RefusedIdeaView> {
    const pair = this.d.pairs.find((p) => p.symbol === r.pairSymbol);
    const fetched = await this.tweet(r);
    const tweet: TweetView = fetched ?? {
      id: tweetIdFromLaunch(r) ?? r.tweetId,
      url: r.tweetUrl,
      text: r.text,
      authorName: r.handle,
      authorHandle: r.handle,
      avatarUrl: null,
      mediaUrls: [],
      createdAt: r.startedAt,
      fetchedAt: r.finishedAt,
    };
    const id = refusalId(r);
    return {
      id,
      ticker: r.ticker,
      name: r.name,
      alternates: r.alternates,
      keyword: r.keyword,
      imagePrompt: r.imagePrompt,
      pair: { symbol: r.pairSymbol, name: pair?.name ?? r.pairSymbol },
      launch: { startedAt: r.startedAt, handle: r.handle, rule: r.ruleId, dryRun: r.dryRun, elapsedMs: r.elapsedMs },
      verdict: { ...r.verdict, hook: r.verdict.hook ?? null },
      model: r.model,
      links: { tweet: r.tweetUrl },
      tweet,
      ...(r.reuse === undefined
        ? {}
        : {
            reuse: r.reuse && {
              imageUrl: refusedImagePath(id),
              chain: r.reuse.chain,
              name: r.reuse.name,
              symbol: r.reuse.symbol,
              tier: r.reuse.tier,
              athMarketCap: r.reuse.athMarketCap,
              holders: r.reuse.holders,
            },
          }),
    };
  }

  private async build(modes: Modes): Promise<Portfolio> {
    const launches = await this.launches();
    const live = await this.liveLaunches(modes === REVALIDATE ? "revalidate" : "serve");
    // Gas counts every launch transaction this wallet paid for: the bot's (failed ones too), and the ones found on
    // chain that the bot never logged.
    const withTx = [...launches.filter((l) => !l.dryRun && l.txHash), ...live.filter((l) => l.origin === "chain")];

    const [ethUsd, ethBalanceWei, launchGas, refused, sources] = await Promise.all([
      this.d.prices.get(),
      this.d.publicClient.getBalance({ address: this.d.wallet }),
      mapLimit(withTx, CONCURRENCY, (l) => this.gasWei(l.txHash)),
      mapLimit(await this.refusals(), CONCURRENCY, (r) => this.refusedView(r)),
      mapLimit(live, CONCURRENCY, async (launch): Promise<TokenSources> => {
        const address = getAddress(launch.tokenAddress as string);
        const mode = modes(address);
        const [asset, fees] = await Promise.all([this.asset(launch, address, mode), this.fees(launch, address, mode)]);
        const value = asset.ok ? asset.value : null;
        const tracked = withMetadataTweet(launch, value);
        const tweet = await this.tweet(tracked);
        return { launch: tracked, address, pair: this.pairFor(tracked, value), asset, fees, tweet };
      }),
    ]);

    const numeraires = new Map<string, TokenView["pair"]>();
    for (const s of sources) if (s.pair.address !== zeroAddress) numeraires.set(s.pair.address.toLowerCase(), s.pair);
    let balances = new Map<string, bigint>();
    let balanceError: string | null = null;
    try {
      balances = await this.balances([
        ...sources.map((s) => s.address),
        ...[...numeraires.values()].map((p) => p.address),
      ]);
    } catch (err) {
      balanceError = `balances: ${(err as Error).message}`;
    }

    // One USD price per numeraire, derived from any of its pools that long.xyz has priced.
    const numerairePrices = new Map<string, number>();
    for (const s of sources) {
      if (!s.asset.ok || !s.asset.value) continue;
      const pool = activePool(s.asset.value);
      const price = pool
        ? numeraireUsd(
            {
              fdvUsdScaled: pool.pool_current_fdv_usd,
              fdvRaw: pool.pool_current_fdv,
              priceUsd: pool.pool_market_data?.pool_price ?? null,
              priceRaw: pool.pool_current_price,
            },
            s.pair.decimals,
          )
        : null;
      const key = s.pair.address.toLowerCase();
      if (price !== null && !numerairePrices.has(key)) numerairePrices.set(key, price);
    }

    const launchGasByTx = new Map<string, bigint | null>();
    withTx.forEach((l, i) => launchGasByTx.set((l.txHash as string).toLowerCase(), launchGas[i] ?? null));

    const tokens = sources.map((s) => this.tokenView(s, balances, numerairePrices, launchGasByTx, balanceError));

    const numeraireHoldings: NumeraireHolding[] = [...numeraires.values()].map((p) => {
      const balance = balances.get(p.address.toLowerCase()) ?? 0n;
      const price = numerairePrices.get(p.address.toLowerCase());
      return {
        symbol: p.symbol,
        address: p.address,
        decimals: p.decimals,
        balance: balance.toString(),
        usd: price === undefined ? (balance === 0n ? 0 : null) : unitsToNumber(balance, p.decimals) * price,
      };
    });

    const gasWeiLaunches = sumBig(launchGas);
    const gasWeiClaims = this.d.store.claimGasWei;
    const gasWeiSwaps = this.d.store.swapGasWei;
    const receivedWeiSwaps = this.d.store.swapReceivedWei;
    const totals = summarize({
      ethBalanceWei,
      ethUsd,
      claimedUsd: tokens.reduce((sum, t) => sum + (t.fees?.claimedUsd ?? 0), 0),
      unclaimedUsd: tokens.reduce((sum, t) => sum + (t.fees?.unclaimedUsd ?? 0), 0),
      tokenHoldingsUsd: tokens.map((t) => t.holdings.tokenUsd),
      numeraireHoldingsUsd: numeraireHoldings.map((n) => n.usd),
      gasWeiLaunches,
      gasWeiClaims,
      gasWeiSwaps,
      receivedWeiSwaps,
    });

    return {
      summary: {
        wallet: this.d.wallet,
        ethBalanceWei: ethBalanceWei.toString(),
        ethUsd,
        ethBalanceUsd: totals.ethBalanceUsd,
        claimedUsd: tokens.reduce((sum, t) => sum + (t.fees?.claimedUsd ?? 0), 0),
        unclaimedUsd: tokens.reduce((sum, t) => sum + (t.fees?.unclaimedUsd ?? 0), 0),
        holdingsUsd: totals.holdingsUsd,
        numeraires: numeraireHoldings.filter((n) => n.balance !== "0"),
        gasWeiLaunches: gasWeiLaunches.toString(),
        gasWeiClaims: gasWeiClaims.toString(),
        gasWeiSwaps: gasWeiSwaps.toString(),
        gasUsd: totals.gasUsd,
        soldWei: receivedWeiSwaps.toString(),
        soldUsd: totals.soldUsd,
        netUsd: totals.netUsd,
        tokenCount: tokens.length,
        failedLaunches: launches.filter((l) => !l.dryRun && l.error).length,
        generatedAt: new Date().toISOString(),
        refreshing: this.refreshingCount(sources.map((s) => s.address)),
        pacing: {
          challenges: this.d.api.pacing.challenges,
          holdUntil: this.d.api.pacing.holdUntil === null ? null : new Date(this.d.api.pacing.holdUntil).toISOString(),
        },
      },
      tokens,
      refused,
    };
  }

  private tokenView(
    s: TokenSources,
    balances: Map<string, bigint>,
    numerairePrices: Map<string, number>,
    launchGasByTx: Map<string, bigint | null>,
    balanceError: string | null,
  ): TokenView {
    const errors: string[] = [];
    if (balanceError) errors.push(balanceError);
    const asset = s.asset.ok ? s.asset.value : null;
    // A figure still on its first fetch is not an error: the card shows "-" until the next poll fills it in.
    if (!s.asset.ok && !s.asset.pending) errors.push(`long.xyz asset: ${s.asset.error}`);
    else if (s.asset.ok && s.asset.warning) errors.push(`long.xyz asset stale: ${s.asset.warning}`);
    if (!s.fees.ok && !s.fees.pending) errors.push(`long.xyz fees: ${s.fees.error}`);
    else if (s.fees.ok && s.fees.warning) errors.push(`long.xyz fees stale: ${s.fees.warning}`);

    const pool = asset ? activePool(asset) : null;
    const base = pool?.base_token ?? null;
    const market: MarketView | null = asset
      ? {
          status: asset.asset_status ?? null,
          pool: asset.asset_current_pool ?? null,
          priceUsd: pool?.pool_market_data?.pool_price ?? null,
          marketCapUsd: pool?.pool_market_data?.pool_market_cap ?? null,
          fdvUsd:
            pool?.pool_current_fdv_usd === null || pool?.pool_current_fdv_usd === undefined
              ? null
              : pool.pool_current_fdv_usd / 1e18,
          volume24hUsd:
            pool?.pool_market_data?.pool_volume_usd_24h ??
            (pool?.pool_volume_24h_usd === null || pool?.pool_volume_24h_usd === undefined
              ? null
              : pool.pool_volume_24h_usd / 1e18),
          priceChange24h: pool?.pool_market_data?.pool_price_change_24h ?? null,
          poolId: pool?.pool_id && /^0x[0-9a-fA-F]{64}$/.test(pool.pool_id) ? (pool.pool_id as Hex) : null,
        }
      : null;

    // Uniswap v4 orders the pool currencies by address, so currency0 is whichever of token and numeraire is lower.
    const tokenIsCurrency0 = s.address.toLowerCase() < s.pair.address.toLowerCase();
    const fees: FeesView | null = s.fees.ok
      ? {
          available: s.fees.value.available,
          claimedUsd: usdFromScaled(s.fees.value.claimed_usd_scaled),
          unclaimedUsd: usdFromScaled(s.fees.value.unclaimed_usd_scaled),
          claimed0: s.fees.value.claimed_fees0,
          claimed1: s.fees.value.claimed_fees1,
          unclaimed0: s.fees.value.unclaimed_fees0,
          unclaimed1: s.fees.value.unclaimed_fees1,
          claimedToken: tokenIsCurrency0 ? s.fees.value.claimed_fees0 : s.fees.value.claimed_fees1,
          claimedNumeraire: tokenIsCurrency0 ? s.fees.value.claimed_fees1 : s.fees.value.claimed_fees0,
          unclaimedToken: tokenIsCurrency0 ? s.fees.value.unclaimed_fees0 : s.fees.value.unclaimed_fees1,
          unclaimedNumeraire: tokenIsCurrency0 ? s.fees.value.unclaimed_fees1 : s.fees.value.unclaimed_fees0,
          fetchedAt: new Date().toISOString(),
        }
      : null;

    const tokenBalance = balances.get(s.address.toLowerCase()) ?? 0n;
    const numeraireBalance = balances.get(s.pair.address.toLowerCase()) ?? 0n;
    const numerairePrice = numerairePrices.get(s.pair.address.toLowerCase());
    const holdings: HoldingsView = {
      tokenBalance: tokenBalance.toString(),
      tokenUsd:
        tokenBalance === 0n
          ? 0
          : market?.priceUsd === null || market?.priceUsd === undefined
            ? null
            : unitsToNumber(tokenBalance, base?.token_decimals ?? 18) * market.priceUsd,
      numeraireBalance: numeraireBalance.toString(),
      numeraireUsd:
        numeraireBalance === 0n
          ? 0
          : numerairePrice === undefined
            ? null
            : unitsToNumber(numeraireBalance, s.pair.decimals) * numerairePrice,
    };

    const xLink = base?.token_uri_data?.social_links?.find((l) => l.label.toLowerCase() === "x")?.url ?? null;
    const txHash = s.launch.txHash ? (s.launch.txHash as Hex) : null;
    const gas = txHash ? launchGasByTx.get(txHash.toLowerCase()) : null;

    return {
      address: s.address,
      ticker: s.launch.ticker || base?.token_symbol || "?",
      name: s.launch.name || base?.token_name || s.launch.ticker,
      imageUrl: tokenImagePath(s.address),
      pair: s.pair,
      links: {
        tweet: s.launch.tweetUrl || null,
        long: longTokenUrl(s.address),
        explorer: txHash ? `${ROBINHOOD_EXPLORER_URL}/tx/${txHash}` : `${ROBINHOOD_EXPLORER_URL}/address/${s.address}`,
        x: xLink && xLink !== s.launch.tweetUrl ? xLink : null,
      },
      launch: {
        txHash,
        startedAt: s.launch.startedAt,
        handle: s.launch.handle,
        gasWei: gas === null || gas === undefined ? null : gas.toString(),
        origin: s.launch.origin,
      },
      market,
      fees,
      holdings,
      tweet: s.tweet,
      claim: this.d.store.latestClaimFor(s.address) ?? null,
      verdict: s.launch.verdict ? { ...s.launch.verdict, hook: s.launch.verdict.hook ?? null } : null,
      errors,
    };
  }
}
