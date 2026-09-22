import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address, Hex, PublicClient } from "viem";
import type { Pair } from "../src/config/pairs.js";
import { refreshIntervalMs, PortfolioService, tweetIdFromLaunch } from "../src/dashboard/service.js";
import { DashboardStore, type ChainLaunch } from "../src/dashboard/store.js";
import type { EthUsdSource } from "../src/dashboard/prices.js";
import type { ParentTweet } from "../src/feed/types.js";
import type { LongApi } from "../src/long/api.js";
import { BuilderFeesSchema, LongAssetSchema } from "../src/long/assets.js";
import { StateStore } from "../src/store/state.js";

const WALLET = "0xD4A2F1679EAC382f13068d2e0b47D37FFc94B13F" as Address;
const TOKEN = "0xd3913e4AcEd9a4f73cEdfB479Cefd3DB9af31E18" as Address;
const NUMERAIRE = "0xF0C4BF4C582cb3836e98394b1d4e7B7281101bE8" as Address;
const TX = "0x314c649ed5a013593e4c71f5476bc7bd99fe80fb4a5a51d424ee0b0e11ae5df9";
const TWEET_URL = "https://twitter.com/Roblox/status/2098954989926584345";

const assetFixture = JSON.parse(readFileSync(new URL("./fixtures/long-asset.json", import.meta.url), "utf8")) as {
  result: unknown;
};

const pairs: Pair[] = [{ symbol: "RBLX", name: "Roblox", kind: "stock", address: NUMERAIRE, decimals: 18 }];

const OTHER = "0x977eB5EB7A8b99973C88b8de27bD9069E9fE1E18" as Address;
const OTHER_TX = "0x2a1319d8793dc512522210e1cb3c044e1bd9adb2a7aee3abf906703cb9546722" as Hex;
const OTHER_TWEET_URL = "https://x.com/Forkfund/status/2102483653871694022";

/** The asset fixture re-dressed as the j7tracker launch, whose metadata links `socialUrl` as its X link. */
function otherAssetFixture(socialUrl = OTHER_TWEET_URL): unknown {
  const asset = structuredClone(assetFixture.result) as {
    asset_address: string;
    auction_pool: { base_token: { token_uri_data: { social_links: { label: string; url: string }[] } } };
  };
  asset.asset_address = OTHER;
  asset.auction_pool.base_token.token_uri_data.social_links = [{ label: "X", url: socialUrl }];
  return asset;
}

function chainLaunch(over: Partial<ChainLaunch>): ChainLaunch {
  return {
    token: OTHER,
    txHash: OTHER_TX,
    blockNumber: "69915771",
    launchedAt: "2026-09-22T19:45:23.000Z",
    name: "First Life on Mars",
    ticker: "ALIEN",
    numeraire: { address: NUMERAIRE, symbol: "RBLX", name: "Roblox", decimals: 18 },
    ...over,
  };
}

function launch(over: Record<string, unknown>) {
  return {
    tweetId: "2098954989926584345",
    tweetUrl: TWEET_URL,
    handle: "roblox",
    ruleId: "account:roblox:RBLX",
    pairSymbol: "RBLX",
    name: "RIA26",
    ticker: "RIA",
    dryRun: false,
    txHash: TX,
    tokenAddress: TOKEN,
    startedAt: "2026-09-13T02:00:41.751Z",
    finishedAt: "2026-09-13T02:00:54.652Z",
    elapsedMs: 12901,
    error: null,
    ...over,
  };
}

describe("tweetIdFromLaunch", () => {
  it("prefers the id in the url and accepts a bare numeric id", () => {
    expect(tweetIdFromLaunch({ tweetUrl: TWEET_URL, tweetId: "x" })).toBe("2098954989926584345");
    expect(tweetIdFromLaunch({ tweetUrl: "https://x.com/i/status/42?s=1", tweetId: "" })).toBe("42");
    expect(tweetIdFromLaunch({ tweetUrl: "", tweetId: "77" })).toBe("77");
    expect(tweetIdFromLaunch({ tweetUrl: "https://x.com/a/status/1000", tweetId: "synthetic-1" })).toBe("1000");
    expect(tweetIdFromLaunch({ tweetUrl: "https://x.com/a", tweetId: "synthetic-1" })).toBeNull();
  });
});

describe("PortfolioService", () => {
  let dir: string;
  let store: DashboardStore | undefined;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-portfolio-"));
  });
  afterEach(async () => {
    await store?.flush();
    await rm(dir, { recursive: true, force: true });
  });

  async function harness() {
    const state = new StateStore(dir);
    await state.load();
    state.recordLaunch(launch({}));
    state.recordLaunch(
      launch({
        tweetId: "9",
        tweetUrl: "https://x.com/a/status/9",
        ticker: "",
        name: "",
        txHash: null,
        tokenAddress: null,
        error: "boom",
      }),
    );
    state.recordLaunch(
      launch({ tweetId: "10", dryRun: true, txHash: null, tokenAddress: "0x0000000000000000000000000000000000000010" }),
    );
    state.recordRefusal({
      tweetId: "11",
      tweetUrl: "https://x.com/roblox/status/11",
      handle: "roblox",
      text: "Our Q3 developer update is live",
      ruleId: "account:roblox:RBLX",
      pairSymbol: "RBLX",
      name: "Quarterly Update",
      ticker: "UPDATE",
      alternates: ["DEVLOG"],
      keyword: "spreadsheet",
      imagePrompt: "a bored cat asleep on a spreadsheet",
      verdict: { score: 2, joke: "a company announcement with no pun in it", threshold: 7, hook: "none" },
      model: "claude-sonnet-5",
      dryRun: false,
      startedAt: "2026-09-13T03:00:00.000Z",
      finishedAt: "2026-09-13T03:00:03.000Z",
      elapsedMs: 3000,
      reuse: {
        chain: "sol",
        address: "So1",
        name: "Quarterly Update",
        symbol: "UPDATE",
        logoUrl: "https://gmgn.ai/external-res/update_v2.webp",
        tier: "name",
        athMarketCap: 250_000,
        holders: 1200,
      },
    });
    await state.flush();

    store = new DashboardStore(dir);
    await store.load();
    const api = {
      getAssetDetails: vi.fn((address: string) =>
        Promise.resolve(LongAssetSchema.parse(address === OTHER ? otherAssetFixture() : assetFixture.result)),
      ),
      getBuilderFees: vi.fn(() =>
        Promise.resolve(
          BuilderFeesSchema.parse({
            available: true,
            claimed_fees0: "1",
            claimed_fees1: "2",
            unclaimed_fees0: "5",
            unclaimed_fees1: "6",
            claimed_usd_scaled: "500000000000000000",
            unclaimed_usd_scaled: "2810000000000000000",
          }),
        ),
      ),
    };
    const publicClient = {
      getBalance: vi.fn(() => Promise.resolve(10n ** 16n)),
      // The wallet holds 1 RIA and none of anything else.
      multicall: vi.fn(({ contracts }: { contracts: { address: string }[] }) =>
        Promise.resolve(contracts.map((c) => ({ status: "success", result: c.address === TOKEN ? 10n ** 18n : 0n }))),
      ),
      getTransactionReceipt: vi.fn(() =>
        Promise.resolve({ gasUsed: 100n, effectiveGasPrice: 2n, status: "success", blockNumber: 1n }),
      ),
    };
    const tweets = {
      fetch: vi.fn((id: string): Promise<ParentTweet | undefined> =>
        Promise.resolve({
          id,
          url: `https://x.com/roblox/status/${id}`,
          authorHandle: "roblox",
          authorName: "Roblox",
          text: "hello world",
          mediaUrls: ["https://pbs.twimg.com/media/x.jpg"],
        }),
      ),
    };
    // What the chain scan has found; empty unless a test puts launches there.
    const chain: ChainLaunch[] = [];
    const chainLaunches = { launches: vi.fn((_mode: "serve" | "revalidate") => Promise.resolve(chain)) };
    const service = new PortfolioService({
      publicClient: publicClient as unknown as PublicClient,
      wallet: WALLET,
      api: Object.assign(api, { pacing: { challenges: 0, holdUntil: null } }) as unknown as LongApi,
      stateDir: dir,
      store,
      prices: { get: () => Promise.resolve(2000) } as unknown as EthUsdSource,
      pairs,
      tweets: tweets,
      chainLaunches,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    });
    /**
     * A first read answers with the long.xyz figures pending and fetches them in the background; this lets those
     * fetches land and reads again, the way the page's next poll would.
     */
    const settled = async () => {
      const first = await service.getPortfolio();
      await new Promise((r) => setTimeout(r, 0));
      service.invalidate();
      return { first, portfolio: await service.getPortfolio() };
    };
    return { service, api, publicClient, tweets, store, chain, chainLaunches, settled };
  }

  it("gives a launch the chain shows this wallet sent a card of its own, and leaves the bot's own to its record", async () => {
    const h = await harness();
    h.chain.push(
      // The bot's own launch, which the scan finds too: the bot's record (tweet, rule, verdict) is the one shown.
      chainLaunch({ token: TOKEN, txHash: TX, ticker: "RIA", launchedAt: "2026-09-13T02:00:54.000Z" }),
      // Launched from j7tracker with the same key; the bot never saw it.
      chainLaunch({}),
    );
    const { portfolio } = await h.settled();
    expect(portfolio.tokens.map((t) => [t.ticker, t.launch.origin])).toEqual([
      ["ALIEN", "chain"],
      ["RIA", "bot"],
    ]);
    const alien = portfolio.tokens[0]!;
    expect(alien).toMatchObject({
      address: OTHER,
      name: "First Life on Mars",
      pair: { symbol: "RBLX", name: "Roblox", address: NUMERAIRE, decimals: 18 },
      verdict: null,
      errors: [],
      // The post the token metadata links to stands in for the trigger tweet the bot would have recorded.
      links: { tweet: OTHER_TWEET_URL, x: null, explorer: `https://robinhoodchain.blockscout.com/tx/${OTHER_TX}` },
      launch: { handle: "Forkfund", startedAt: "2026-09-22T19:45:23.000Z", txHash: OTHER_TX, gasWei: "200" },
      tweet: { id: "2102483653871694022" },
      fees: { unclaimedUsd: 2.81 },
    });
    expect(portfolio.tokens[1]?.links.tweet).toBe(TWEET_URL);
    // Its launch gas counts toward the wallet's spend next to the bot's.
    expect(portfolio.summary).toMatchObject({ tokenCount: 2, gasWeiLaunches: "400" });
    // Claims, fee refreshes and the logo proxy accept it like any bot launch.
    expect((await h.service.findLaunch(OTHER.toLowerCase()))?.origin).toBe("chain");
    expect((await h.service.knownAssets()).get(OTHER.toLowerCase())).toMatchObject({ symbol: "ALIEN", kind: "token" });
  });

  it("shows a chain-found launch without a tweet when its metadata links no post, and rescans on Refresh", async () => {
    const h = await harness();
    h.chain.push(chainLaunch({}));
    h.api.getAssetDetails.mockImplementation(() =>
      Promise.resolve(LongAssetSchema.parse(otherAssetFixture("https://example.com/not-a-post"))),
    );
    const { portfolio } = await h.settled();
    const alien = portfolio.tokens.find((t) => t.address === OTHER)!;
    expect(alien.links.tweet).toBeNull();
    expect(alien.links.x).toBe("https://example.com/not-a-post");
    expect(alien.launch.handle).toBe("");
    expect(alien.tweet).toBeNull();
    expect(h.chainLaunches.launches).not.toHaveBeenCalledWith("revalidate");
    await h.service.getPortfolio(true);
    expect(h.chainLaunches.launches).toHaveBeenCalledWith("revalidate");
  });

  it("joins the launch log with long.xyz, the chain and the trigger tweet", async () => {
    const h = await harness();
    // long.xyz takes a moment to answer, as it does for real; the first read must not wait for it.
    const fees = h.api.getBuilderFees.getMockImplementation()!;
    h.api.getBuilderFees.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(fees()), 0)),
    );
    const { first, portfolio } = await h.settled();
    // The first read did not wait for long.xyz: the card was there with its figures on the way.
    expect(first.tokens[0]).toMatchObject({ ticker: "RIA", fees: null, market: null, errors: [] });
    expect(first.summary.refreshing).toBe(1);
    expect(portfolio.summary.refreshing).toBe(0);
    expect(portfolio.tokens).toHaveLength(1);
    const token = portfolio.tokens[0]!;
    expect(token.ticker).toBe("RIA");
    expect(token.pair).toMatchObject({ symbol: "RBLX", decimals: 18 });
    expect(token.links.long).toBe(`https://app.long.xyz/tokens/${TOKEN}`);
    expect(token.links.tweet).toBe(TWEET_URL);
    expect(token.market?.marketCapUsd).toBeCloseTo(20043.8, 0);
    expect(token.fees).toMatchObject({
      unclaimedUsd: 2.81,
      claimedUsd: 0.5,
      unclaimedToken: "5",
      unclaimedNumeraire: "6",
    });
    expect(token.holdings.tokenUsd).toBeCloseTo(2.0044e-5, 8);
    expect(token.launch.gasWei).toBe("200");
    expect(token.tweet).toMatchObject({ authorHandle: "roblox", text: "hello world" });
    expect(token.errors).toEqual([]);
    expect(portfolio.summary).toMatchObject({
      tokenCount: 1,
      failedLaunches: 1,
      gasWeiLaunches: "200",
      claimedUsd: 0.5,
    });
    expect(portfolio.summary.netUsd).toBeCloseTo(2.81 + 2.0044e-5 - 4e-13, 6);
  });

  it("lists the judge's refusals with the pair's name, the verdict and the tweet", async () => {
    const h = await harness();
    const portfolio = await h.service.getPortfolio();
    expect(portfolio.tokens.map((t) => t.ticker)).toEqual(["RIA"]);
    expect(portfolio.tokens[0]?.verdict).toBeNull();
    expect(portfolio.refused).toHaveLength(1);
    expect(portfolio.refused[0]).toMatchObject({
      id: "11:account:roblox:RBLX",
      ticker: "UPDATE",
      name: "Quarterly Update",
      alternates: ["DEVLOG"],
      pair: { symbol: "RBLX", name: "Roblox" },
      launch: { handle: "roblox", rule: "account:roblox:RBLX", dryRun: false, elapsedMs: 3000 },
      verdict: { score: 2, threshold: 7, hook: "none" },
      model: "claude-sonnet-5",
      links: { tweet: "https://x.com/roblox/status/11" },
      tweet: { id: "11", text: "hello world" },
      reuse: {
        imageUrl: "/api/refused/11%3Aaccount%3Aroblox%3ARBLX/image",
        chain: "sol",
        name: "Quarterly Update",
        symbol: "UPDATE",
        tier: "name",
        athMarketCap: 250_000,
        holders: 1200,
      },
    });
    expect(await h.service.refusedImageSource("11:account:roblox:RBLX")).toBe(
      "https://gmgn.ai/external-res/update_v2.webp",
    );
    expect(await h.service.refusedImageSource("12:account:roblox:RBLX")).toBeUndefined();
  });

  it("stands the judged text in for a refusal's tweet when X will not serve the post", async () => {
    const h = await harness();
    h.tweets.fetch.mockImplementation(() => Promise.resolve(undefined));
    const portfolio = await h.service.getPortfolio(true);
    expect(portfolio.tokens[0]?.tweet).toBeNull();
    expect(portfolio.refused[0]?.tweet).toMatchObject({
      id: "11",
      authorHandle: "roblox",
      text: "Our Q3 developer update is live",
      mediaUrls: [],
    });
  });

  it("fetches tweets and receipts once and keeps them in the store", async () => {
    const h = await harness();
    await h.service.getPortfolio();
    await h.service.getPortfolio(true);
    // One lookup for the launch's tweet and one for the refusal's.
    expect(h.tweets.fetch).toHaveBeenCalledTimes(2);
    expect(h.publicClient.getTransactionReceipt).toHaveBeenCalledTimes(1);
    expect(h.store.getTweet("2098954989926584345")?.text).toBe("hello world");
    expect(h.store.getReceipt(TX)?.gasWei).toBe("200");
  });

  it("degrades a token instead of the page when long.xyz fails, and retries a missing tweet later", async () => {
    const h = await harness();
    h.api.getBuilderFees.mockImplementation(() => Promise.reject(new Error("cloudflare 403")));
    h.tweets.fetch.mockImplementation(() => Promise.resolve(undefined));
    const { portfolio: first } = await h.settled();
    expect(first.tokens[0]?.fees).toBeNull();
    expect(first.tokens[0]?.tweet).toBeNull();
    expect(first.tokens[0]?.errors.join()).toMatch(/long.xyz fees: cloudflare 403/);
    expect(first.summary.unclaimedUsd).toBe(0);
    // A failed figure is not asked for again at once, so the page's polling cannot hammer a blocked endpoint.
    expect(h.api.getBuilderFees).toHaveBeenCalledTimes(1);
    h.service.invalidate();
    await h.service.getPortfolio();
    expect(h.api.getBuilderFees).toHaveBeenCalledTimes(1);
    // The Refresh button insists.
    await h.service.getPortfolio(true);
    expect(h.api.getBuilderFees).toHaveBeenCalledTimes(2);
    // The launch's tweet and the refusal's were each asked for once; a miss waits before it is asked again.
    expect(h.tweets.fetch).toHaveBeenCalledTimes(2);
  });

  it("serves stale figures while refreshing, keeps them through a failed refresh, and awaits one token on demand", async () => {
    const h = await harness();
    const { portfolio } = await h.settled();
    expect(portfolio.tokens[0]?.fees?.unclaimedUsd).toBe(2.81);
    expect(h.api.getBuilderFees).toHaveBeenCalledTimes(1);

    // A cached figure is served as is on a plain read, however the fetch behind it goes.
    h.api.getBuilderFees.mockImplementation(() => Promise.reject(new Error("cloudflare 403")));
    h.service.invalidate(TOKEN);
    const stale = await h.service.getPortfolio();
    expect(stale.tokens[0]?.fees?.unclaimedUsd).toBe(2.81);
    await new Promise((r) => setTimeout(r, 0));
    h.service.invalidate();
    const after = await h.service.getPortfolio();
    expect(after.tokens[0]?.fees?.unclaimedUsd).toBe(2.81);
    expect(after.tokens[0]?.errors.join()).toMatch(
      /long.xyz fees stale: showing figures from 0 min ago; the last refresh failed: cloudflare 403/,
    );

    // After a claim the token's own figures are refreshed before the answer, and only that token's.
    h.api.getBuilderFees.mockImplementation(() =>
      Promise.resolve(
        BuilderFeesSchema.parse({
          available: true,
          claimed_fees0: "6",
          claimed_fees1: "8",
          unclaimed_fees0: "0",
          unclaimed_fees1: "0",
          claimed_usd_scaled: "3310000000000000000",
          unclaimed_usd_scaled: "0",
        }),
      ),
    );
    const calls = h.api.getBuilderFees.mock.calls.length;
    const view = await h.service.getToken(TOKEN);
    expect(view?.fees?.unclaimedUsd).toBe(0);
    expect(view?.errors).toEqual([]);
    expect(h.api.getBuilderFees).toHaveBeenCalledTimes(calls + 1);
  });

  it("polls a token's figures on a schedule set by its age", () => {
    const now = Date.parse("2026-09-20T12:00:00.000Z");
    expect(refreshIntervalMs("2026-09-20T11:00:00.000Z", now)).toBe(30_000);
    expect(refreshIntervalMs("2026-09-19T12:00:00.000Z", now)).toBe(5 * 60_000);
    expect(refreshIntervalMs("2026-09-01T12:00:00.000Z", now)).toBe(30 * 60_000);
    expect(refreshIntervalMs("garbage", now)).toBe(30_000);
  });
});
