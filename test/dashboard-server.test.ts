import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import { BotError, type BotService } from "../src/dashboard/bots.js";
import { ClaimError, type ClaimService } from "../src/dashboard/claims.js";
import { ImageError, type TokenImageProxy } from "../src/dashboard/images.js";
import { DeployError } from "../src/dashboard/deploy.js";
import { createDashboardApp, REQUEST_HEADER_VALUE, type DeployApi } from "../src/dashboard/server.js";
import type { PortfolioService } from "../src/dashboard/service.js";
import { SpendReader } from "../src/dashboard/spend.js";
import { SwapError, type SwapService } from "../src/dashboard/swaps.js";
import type {
  ApiError,
  BotOverview,
  ClaimRecord,
  DeployRecord,
  DeployRequest,
  FeedSnapshot,
  FeedStreamEvent,
  Portfolio,
  RulesView,
  SettingsSeeds,
  SettingsView,
  SpendView,
  SwapQuoteView,
  StagedImage,
  SwapRecord,
  TweetView,
} from "../src/dashboard/types.js";
import { loadPairs } from "../src/config/pairs.js";
import { feedStatus, followNotice, truthPost } from "./helpers/feed.js";
import { record } from "./helpers/instance.js";

const pairs = await loadPairs();
const seeds: SettingsSeeds = {
  mode: "dry-run",
  pairSource: "rule",
  tickerSource: "punchline",
  nameSource: "around-ticker",
  imageSource: "reuse",
  reuseMissPolicy: "skip",
  reuseMinAthMcap: 25_000,
  reuseImageTimeoutMs: 5000,
  liveImageTimeoutMs: 12_000,
  generateImageTimeoutMs: 40_000,
  claudeModel: "claude-sonnet-5",
  imageModel: "gpt-image-1",
};
const RULES =
  "rules:\n  # first\n  - { type: account, handle: tesla, pair: TSLA, keyword: truck }\n  - { type: account, handle: nvidia, pair: NVDA }\n";

const WALLET = "0xD4A2F1679EAC382f13068d2e0b47D37FFc94B13F" as Address;
const TOKEN = "0xd3913e4AcEd9a4f73cEdfB479Cefd3DB9af31E18" as Address;

const pending: ClaimRecord = {
  id: "c1",
  tokenAddress: TOKEN,
  txHash: "0xabc",
  status: "pending",
  startedAt: new Date().toISOString(),
  finishedAt: null,
  expectedFees0: "1",
  expectedFees1: "2",
  currency0: TOKEN,
  currency1: TOKEN,
  gasWei: null,
  error: null,
};

const pendingSwap: SwapRecord = {
  id: "s1",
  tokenAddress: TOKEN,
  symbol: "RIA",
  decimals: 18,
  kind: "token",
  status: "pending",
  step: "swapping",
  provider: "rialto",
  slippageBps: 100,
  startedAt: new Date().toISOString(),
  finishedAt: null,
  amountIn: "5",
  expectedOutWei: "3",
  minOutWei: "2",
  receivedWei: null,
  approveTxHash: null,
  txHash: "0xdef",
  gasWei: null,
  error: null,
};

const quote: SwapQuoteView = {
  tokenAddress: TOKEN,
  symbol: "RIA",
  decimals: 18,
  kind: "token",
  amountIn: "5",
  amountOutWei: "3",
  minOutWei: "2",
  provider: "rialto",
  slippageBps: 100,
  priceImpactPct: null,
  needsApproval: true,
  quotedAt: new Date().toISOString(),
};

const portfolio: Portfolio = {
  summary: {
    wallet: WALLET,
    ethBalanceWei: "1",
    ethUsd: null,
    ethBalanceUsd: null,
    claimedUsd: 0,
    unclaimedUsd: 0,
    holdingsUsd: 0,
    numeraires: [],
    gasWeiLaunches: "0",
    gasWeiClaims: "0",
    gasWeiSwaps: "0",
    gasUsd: null,
    soldWei: "0",
    soldUsd: null,
    apiUsd: 0,
    apiSince: null,
    netUsd: null,
    tokenCount: 0,
    failedLaunches: 0,
    generatedAt: new Date().toISOString(),
    refreshing: 0,
    pacing: { challenges: 0, holdUntil: null },
  },
  tokens: [],
};

function build(opts: { envLive?: boolean; here?: boolean; imagesDown?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "elimeme-server-"));
  const rulesFile = join(dir, "rules.yaml");
  writeFileSync(rulesFile, RULES, "utf8");
  const instance = {
    ...record({
      pid: 55,
      stateDir: dir,
      feed: {
        connected: true,
        connectedAt: "now",
        lastEventAt: "now",
        lastTweetAt: null,
        handles: ["tesla"],
        tracking: { checkedAt: null, untracked: [], error: null },
      },
    }),
    stale: false,
    here: true,
  };
  const overview: BotOverview = {
    dashboard: {
      pid: 1,
      startedAt: "now",
      cwd: dir,
      stateDir: dir,
      rulesFile,
      cacheDir: dir,
      home: dir,
      envLive: opts.envLive ?? false,
      build: instance.build,
    },
    instances: opts.here ? [instance] : [],
    here: opts.here ? instance : null,
    warnings: [],
    generatedAt: "now",
  };
  const bots = {
    overview: vi.fn(() => Promise.resolve(overview)),
    start: vi.fn(() => Promise.resolve(instance)),
    stop: vi.fn((pid: number) => {
      if (pid !== 55) throw new BotError("no such bot", 404, "unknown_instance");
      return Promise.resolve({ pid, requestedAt: "now" });
    }),
    kill: vi.fn(() => Promise.resolve()),
    restart: vi.fn(() => Promise.reject(new BotError("exited", 500, "start_failed", ["boom"]))),
    forget: vi.fn(() => Promise.resolve()),
    logTail: vi.fn(() => Promise.resolve({ file: "bot.log", lines: ["a", "b"] })),
  };
  const portfolioService = {
    getPortfolio: vi.fn(() => Promise.resolve(portfolio)),
    getToken: vi.fn((address: string) =>
      Promise.resolve(address.toLowerCase() === TOKEN.toLowerCase() ? { address: TOKEN } : undefined),
    ),
    findLaunch: vi.fn((address: string) =>
      Promise.resolve(address.toLowerCase() === TOKEN.toLowerCase() ? { tokenAddress: TOKEN } : undefined),
    ),
    imageSource: vi.fn((address: string) =>
      Promise.resolve(
        address.toLowerCase() === TOKEN.toLowerCase() ? `https://storage.long.xyz/tokens/${address}.png` : undefined,
      ),
    ),
    invalidate: vi.fn(),
  };
  const logo = { bytes: Buffer.from("PNG!"), mime: "image/png", etag: '"logo-1"' };
  const images = {
    get: vi.fn((_address: string, source: string) => {
      if (source.endsWith("/missing.png")) return Promise.resolve(null);
      if (opts.imagesDown) return Promise.reject(new ImageError("blocked", 502, "upstream_challenge"));
      return Promise.resolve(logo);
    }),
  };
  const claims = {
    start: vi.fn((address: string) => {
      if (address.toLowerCase() !== TOKEN.toLowerCase()) throw new ClaimError("unknown", 404, "unknown_token");
      throw new ClaimError("already pending", 409, "claim_pending", pending);
    }),
    get: vi.fn((id: string) => Promise.resolve(id === "c1" ? pending : undefined)),
    list: vi.fn(() => [pending]),
  };
  const swaps = {
    quote: vi.fn((req: { token: string }) => {
      if (req.token.toLowerCase() !== TOKEN.toLowerCase()) throw new SwapError("unknown", 404, "unknown_asset");
      return Promise.resolve(quote);
    }),
    start: vi.fn((req: { token: string }) => {
      if (req.token.toLowerCase() !== TOKEN.toLowerCase()) throw new SwapError("unknown", 404, "unknown_asset");
      throw new SwapError("already selling", 409, "swap_pending", pendingSwap);
    }),
    get: vi.fn((id: string) => Promise.resolve(id === "s1" ? pendingSwap : undefined)),
    list: vi.fn(() => Promise.resolve([pendingSwap])),
  };
  const refreshFees = vi.fn(() => Promise.resolve({}));
  const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
  const spend = new SpendReader(join(dir, "spend.jsonl"));
  const tweets = {
    get: vi.fn((id: string): Promise<TweetView | null> =>
      Promise.resolve(id === "2103989443711598610" ? tweetView : null),
    ),
  };
  const feedListeners = new Set<(event: FeedStreamEvent) => void>();
  const feed = {
    snapshot: vi.fn((): FeedSnapshot => ({ seq: 3, status: feedStatus, items: [truthPost] })),
    subscribe: vi.fn((listener: (event: FeedStreamEvent) => void) => {
      feedListeners.add(listener);
      return () => feedListeners.delete(listener);
    }),
    /** Pushes a change to every open stream, the way the service does. */
    push: (event: FeedStreamEvent) => feedListeners.forEach((l) => l(event)),
    listeners: feedListeners,
  };
  const staged: StagedImage = {
    id: "11111111-1111-4111-8111-111111111111",
    url: "/api/deploy/images/11111111-1111-4111-8111-111111111111",
    source: "upload",
    mime: "image/png",
    bytes: 4,
    borrowed: null,
    generated: null,
  };
  const deploy = {
    list: vi.fn(() => Promise.resolve([pendingDeploy])),
    get: vi.fn((id: string) => Promise.resolve(id === "d1" ? pendingDeploy : undefined)),
    start: vi.fn((req: DeployRequest) => {
      if (req.ticker === "KANT") throw new DeployError("already launching", 409, "deploy_pending", pendingDeploy);
      return Promise.resolve({ ...pendingDeploy, id: "d2", ticker: req.ticker, name: req.name });
    }),
    checkTicker: vi.fn((input: string) =>
      Promise.resolve({
        input,
        normalized: input.toUpperCase(),
        available: input !== "taken",
        reason: null,
        suggestions: [],
      }),
    ),
    ideas: vi.fn((tweetId: string, pair?: string) =>
      Promise.resolve({
        tweetId,
        pair: pair ?? "TSLA",
        pairOutcome: "rule",
        candidates: [],
        keyword: "k",
        prompt: { model: "claude-sonnet-5", system: "You name memecoins", user: "Tweet by @toly" },
      }),
    ),
    stageUrl: vi.fn((url: string, source: string) => Promise.resolve({ ...staged, source })),
    stageUpload: vi.fn((file: { bytes: Uint8Array; mime: string }) =>
      Promise.resolve({ ...staged, mime: file.mime, bytes: file.bytes.length }),
    ),
    stageGenerated: vi.fn(() => Promise.resolve({ ...staged, source: "generated" })),
    stageLogos: vi.fn(() => Promise.resolve([{ ...staged, source: "found" }])),
    image: vi.fn((id: string) =>
      Promise.resolve(id === staged.id ? { bytes: Buffer.from("PNG!"), mime: "image/png", etag: `"${id}"` } : null),
    ),
  };
  const app = createDashboardApp({
    portfolio: portfolioService as unknown as PortfolioService,
    claims: claims as unknown as ClaimService,
    swaps: swaps as unknown as SwapService,
    bots: bots as unknown as BotService,
    images: images as unknown as TokenImageProxy,
    spend,
    tweets,
    feed,
    deploy: deploy as unknown as DeployApi,
    settings: { stateDir: dir, seeds, envLive: opts.envLive ?? false, canGenerate: true },
    rules: { file: rulesFile, pairs },
    refreshFees,
    wallet: WALLET,
    staticDir: "does-not-exist",
    allowedOrigins: ["http://127.0.0.1:4780"],
    log: log as never,
  });
  return {
    app,
    claims,
    swaps,
    refreshFees,
    portfolioService,
    bots,
    images,
    tweets,
    deploy,
    feed,
    staged,
    dir,
    rulesFile,
    spend,
  };
}

const pendingDeploy: DeployRecord = {
  id: "d1",
  tweetId: "2103989443711598610",
  tweetUrl: "https://x.com/toly/status/2103989443711598610",
  platform: "x",
  handle: "toly",
  name: "Kant Explain",
  ticker: "KANT",
  pairSymbol: "TSLA",
  numeraire: "0x322F0929c4625eD5bAd873c95208D54E1c003b2d",
  image: { id: "11111111-1111-4111-8111-111111111111", source: "upload", borrowed: null },
  website: null,
  description: "d",
  dryRun: true,
  status: "pending",
  step: "prepare",
  startedAt: "now",
  finishedAt: null,
  imageCid: "imgcid",
  metadataCid: null,
  txHash: null,
  tokenAddress: null,
  gasWei: null,
  error: null,
};

const tweetView: TweetView = {
  version: 2,
  id: "2103989443711598610",
  url: "https://x.com/toly/status/2103989443711598610",
  text: "They Kant explain it",
  authorName: "toly",
  authorHandle: "toly",
  avatarUrl: null,
  verified: true,
  mediaUrls: [],
  kind: "quote",
  createdAt: "2026-09-26T23:25:48.000Z",
  stats: { likes: 24, replies: 2, retweets: null, views: null },
  replyTo: null,
  parent: null,
  fetchedAt: "now",
  profile: null,
};

const guarded = { "X-Requested-With": REQUEST_HEADER_VALUE };
const json = { ...guarded, "Content-Type": "application/json" };

describe("dashboard API", () => {
  it("reports health and serves the portfolio", async () => {
    const { app } = build();
    const health = (await (await app.request("/api/health")).json()) as {
      ok: boolean;
      wallet: string;
      staticServed: boolean;
    };
    expect(health).toMatchObject({ ok: true, wallet: WALLET, staticServed: false });
    const res = await app.request("/api/portfolio?fresh=1");
    expect(res.status).toBe(200);
    expect(((await res.json()) as Portfolio).summary.wallet).toBe(WALLET);
  });

  it("serves the feed whole, and as a stream that opens with the snapshot and follows with each change", async () => {
    const h = build();
    const snapshot = (await (await h.app.request("/api/feed")).json()) as FeedSnapshot;
    expect(snapshot).toMatchObject({
      seq: 3,
      status: { connected: true },
      items: [{ id: truthPost.id, platform: "truth" }],
    });

    const res = await h.app.request("/api/feed/events");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const read = async (): Promise<string> => decoder.decode((await reader.read()).value);
    /** One SSE frame: read until the blank line that ends it. */
    const frame = async (): Promise<string> => {
      let text = await read();
      while (!text.includes("\n\n")) text += await read();
      return text;
    };
    const dataOf = (text: string): FeedStreamEvent =>
      JSON.parse(text.split("data: ")[1]!.split("\n")[0]!) as FeedStreamEvent;
    const first = await frame();
    expect(first).toMatch(/^event: snapshot\ndata: .*\nid: 3\n\n$/);
    const opening = dataOf(first);
    expect(opening).toMatchObject({ type: "snapshot", seq: 3, snapshot: { items: [{ id: truthPost.id }] } });
    expect(h.feed.listeners.size).toBe(1);

    h.feed.push({ seq: 4, type: "item", item: followNotice });
    const second = await frame();
    expect(second).toMatch(/^event: item\ndata: .*\nid: 4\n\n$/);
    expect(dataOf(second)).toMatchObject({ seq: 4, type: "item", item: { id: followNotice.id } });

    await reader.cancel();
    await vi.waitFor(() => expect(h.feed.listeners.size).toBe(0));
  });

  it("serves a post by id, and says when X will not serve it or the id is not one", async () => {
    const { app, tweets } = build();
    const ok = await app.request("/api/tweets/2103989443711598610");
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as TweetView).stats).toEqual({ likes: 24, replies: 2, retweets: null, views: null });
    const gone = await app.request("/api/tweets/1");
    expect(gone.status).toBe(404);
    expect(((await gone.json()) as ApiError).code).toBe("tweet_unavailable");
    const bad = await app.request("/api/tweets/not-an-id");
    expect(bad.status).toBe(400);
    expect(tweets.get).toHaveBeenCalledTimes(2);
  });

  it("starts a manual deploy, polls it, and passes a pending one back with the refusal", async () => {
    const { app, deploy } = build();
    const body = {
      tweetId: "2103989443711598610",
      name: "Pink Truck",
      ticker: "pink",
      pair: "TSLA",
      imageId: "11111111-1111-4111-8111-111111111111",
      website: "https://pink.example",
    };
    const started = await app.request("/api/deploy", { method: "POST", headers: json, body: JSON.stringify(body) });
    expect(started.status).toBe(202);
    expect(((await started.json()) as { deploy: DeployRecord }).deploy).toMatchObject({ id: "d2", ticker: "pink" });
    expect(deploy.start).toHaveBeenCalledWith(body);

    const polled = await app.request("/api/deploy/d1");
    expect(polled.status).toBe(200);
    expect(((await polled.json()) as DeployRecord).step).toBe("prepare");
    expect((await app.request("/api/deploy/nope")).status).toBe(404);
    expect(((await (await app.request("/api/deploy")).json()) as DeployRecord[]).map((d) => d.id)).toEqual(["d1"]);

    const again = await app.request("/api/deploy", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ ...body, ticker: "KANT" }),
    });
    expect(again.status).toBe(409);
    expect(((await again.json()) as ApiError).deploy?.id).toBe("d1");

    const bad = await app.request("/api/deploy", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ ...body, imageId: "not-a-uuid", name: "" }),
    });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as ApiError).code).toBe("invalid_deploy");
    expect((await app.request("/api/deploy", { method: "POST", body: JSON.stringify(body) })).status).toBe(403);
  });

  it("checks tickers, asks for ideas, and stages pictures from a URL, an upload, the model and gmgn", async () => {
    const { app, deploy, staged } = build();
    const check = await app.request("/api/deploy/ticker/taken");
    expect(((await check.json()) as { available: boolean }).available).toBe(false);

    const ideas = await app.request("/api/deploy/ideas", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ tweetId: "2103989443711598610", pair: "OPENAIx1L" }),
    });
    expect(ideas.status).toBe(200);
    expect(deploy.ideas).toHaveBeenCalledWith("2103989443711598610", "OPENAIx1L");

    const fromUrl = await app.request("/api/deploy/images/url", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ url: "https://pbs.twimg.com/media/one.jpg", source: "tweet" }),
    });
    expect(((await fromUrl.json()) as StagedImage).source).toBe("tweet");
    expect(deploy.stageUrl).toHaveBeenCalledWith("https://pbs.twimg.com/media/one.jpg", "tweet");

    const form = new FormData();
    form.append("file", new File([new Uint8Array([1, 2, 3, 4])], "logo.png", { type: "image/png" }));
    const uploaded = await app.request("/api/deploy/images/upload", { method: "POST", headers: guarded, body: form });
    expect(uploaded.status).toBe(200);
    expect((await uploaded.json()) as StagedImage).toMatchObject({ mime: "image/png", bytes: 4 });
    const noFile = await app.request("/api/deploy/images/upload", {
      method: "POST",
      headers: guarded,
      body: new FormData(),
    });
    expect(noFile.status).toBe(400);

    const generated = await app.request("/api/deploy/images/generate", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ tweetId: "2103989443711598610", scene: "a truck", pair: "TSLA" }),
    });
    expect(((await generated.json()) as StagedImage).source).toBe("generated");
    const logos = await app.request("/api/deploy/images/logos", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ tweetId: "2103989443711598610", name: "Pink Truck", ticker: "PINK" }),
    });
    expect(((await logos.json()) as StagedImage[]).map((s) => s.source)).toEqual(["found"]);

    const image = await app.request(`/api/deploy/images/${staged.id}`);
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(await image.text()).toBe("PNG!");
    const cached = await app.request(`/api/deploy/images/${staged.id}`, {
      headers: { "if-none-match": `"${staged.id}"` },
    });
    expect(cached.status).toBe(304);
    expect((await app.request("/api/deploy/images/22222222-2222-4222-8222-222222222222")).status).toBe(404);
  });

  it("serves the API-credit ledger for a range and refuses an unknown range", async () => {
    const { app, dir } = build();
    const call = {
      v: 1,
      type: "call",
      at: new Date().toISOString(),
      source: "bot",
      provider: "anthropic",
      purpose: "naming",
      model: "claude-sonnet-5",
      ok: true,
      error: null,
      ms: 800,
      tokens: { input: 900, cacheWrite: 0, cacheRead: 0, output: 300 },
      usd: 0.0048,
      basis: "tokens",
      tag: { tweetId: "1", handle: "tesla", ruleId: "tesla", dryRun: false },
    };
    writeFileSync(join(dir, "spend.jsonl"), `${JSON.stringify(call)}\n`, "utf8");
    const res = await app.request("/api/spend?range=24h");
    expect(res.status).toBe(200);
    const view = (await res.json()) as SpendView;
    expect(view).toMatchObject({ range: "24h", calls: 1, usd: 0.0048 });
    expect(view.recent[0]).toMatchObject({ purpose: "naming", outcome: "pending" });
    expect(((await (await app.request("/api/spend")).json()) as SpendView).range).toBe("7d");
    const bad = await app.request("/api/spend?range=1y");
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as ApiError).code).toBe("invalid_range");
  });

  it("refuses mutations that do not come from the dashboard page", async () => {
    const { app, claims } = build();
    const noHeader = await app.request(`/api/tokens/${TOKEN}/claim`, { method: "POST" });
    expect(noHeader.status).toBe(403);
    const badOrigin = await app.request(`/api/tokens/${TOKEN}/claim`, {
      method: "POST",
      headers: { ...guarded, Origin: "https://evil.example" },
    });
    expect(badOrigin.status).toBe(403);
    expect(claims.start).not.toHaveBeenCalled();
    const good = await app.request(`/api/tokens/${TOKEN}/claim`, {
      method: "POST",
      headers: { ...guarded, Origin: "http://127.0.0.1:4780" },
    });
    expect(good.status).toBe(409);
    expect(claims.start).toHaveBeenCalledTimes(1);
  });

  it("maps claim errors to their status and returns the pending record on 409", async () => {
    const { app } = build();
    const res = await app.request(`/api/tokens/${TOKEN}/claim`, { method: "POST", headers: guarded });
    expect(res.status).toBe(409);
    expect((await res.json()) as unknown).toMatchObject({ code: "claim_pending", claim: { id: "c1" } });
    const unknown = await app.request("/api/tokens/0x0000000000000000000000000000000000000001/claim", {
      method: "POST",
      headers: guarded,
    });
    expect(unknown.status).toBe(404);
  });

  it("serves tokens and claims, and 404s what it does not know", async () => {
    const { app } = build();
    expect((await app.request(`/api/tokens/${TOKEN}`)).status).toBe(200);
    expect((await app.request("/api/tokens/0x0000000000000000000000000000000000000001")).status).toBe(404);
    expect((await app.request("/api/claims/c1")).status).toBe(200);
    expect((await app.request("/api/claims/zzz")).status).toBe(404);
    expect(((await (await app.request("/api/claims")).json()) as ClaimRecord[]).map((c) => c.id)).toEqual(["c1"]);
    expect((await app.request("/api/nope")).status).toBe(404);
  });

  it("serves token logos through the image proxy with cache validators", async () => {
    const { app, images, portfolioService } = build();
    const res = await app.request(`/api/tokens/${TOKEN}/image`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("etag")).toBe('"logo-1"');
    expect(res.headers.get("cache-control")).toBe("private, max-age=3600");
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("PNG!");
    expect(images.get).toHaveBeenCalledWith(TOKEN, `https://storage.long.xyz/tokens/${TOKEN}.png`);

    const revalidate = await app.request(`/api/tokens/${TOKEN}/image`, { headers: { "If-None-Match": '"logo-1"' } });
    expect(revalidate.status).toBe(304);
    expect(revalidate.headers.get("etag")).toBe('"logo-1"');

    const unknown = await app.request("/api/tokens/0x0000000000000000000000000000000000000001/image");
    expect(unknown.status).toBe(404);
    expect((await unknown.json()) as unknown).toMatchObject({ code: "unknown_token" });

    portfolioService.imageSource.mockResolvedValueOnce("https://storage.long.xyz/tokens/missing.png");
    const missing = await app.request(`/api/tokens/${TOKEN}/image`);
    expect(missing.status).toBe(404);
    expect((await missing.json()) as unknown).toMatchObject({ code: "no_image" });
  });

  it("reports an upstream image failure as a 502 with its code", async () => {
    const { app } = build({ imagesDown: true });
    const res = await app.request(`/api/tokens/${TOKEN}/image`);
    expect(res.status).toBe(502);
    expect((await res.json()) as unknown).toMatchObject({ code: "upstream_challenge", error: "blocked" });
  });

  it("proxies the long.xyz fee refresh and invalidates the token", async () => {
    const { app, refreshFees, portfolioService } = build();
    const res = await app.request(`/api/tokens/${TOKEN}/fees/refresh`, { method: "POST", headers: guarded });
    expect(res.status).toBe(200);
    expect(refreshFees).toHaveBeenCalledWith(TOKEN);
    expect(portfolioService.invalidate).toHaveBeenCalledWith(TOKEN);
  });

  it("quotes and starts swaps from a JSON body, passing amount and slippage through", async () => {
    const { app, swaps } = build();
    const quoted = await app.request("/api/swaps/quote", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ token: TOKEN, amount: "5", slippageBps: 50 }),
    });
    expect(quoted.status).toBe(200);
    expect(((await quoted.json()) as SwapQuoteView).amountOutWei).toBe("3");
    expect(swaps.quote).toHaveBeenCalledWith({ token: TOKEN, amount: "5", slippageBps: 50 });

    const started = await app.request("/api/swaps", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ token: TOKEN }),
    });
    expect(started.status).toBe(409);
    expect((await started.json()) as unknown).toMatchObject({ code: "swap_pending", swap: { id: "s1" } });
    expect(swaps.start).toHaveBeenCalledWith({ token: TOKEN });

    const noBody = await app.request("/api/swaps/quote", { method: "POST", headers: guarded, body: "not json" });
    expect(noBody.status).toBe(400);
    expect(swaps.quote).toHaveBeenCalledTimes(1);
    const noHeader = await app.request("/api/swaps", { method: "POST", body: JSON.stringify({ token: TOKEN }) });
    expect(noHeader.status).toBe(403);
  });

  it("serves swaps and 404s unknown ones", async () => {
    const { app } = build();
    expect(((await (await app.request("/api/swaps")).json()) as SwapRecord[]).map((s) => s.id)).toEqual(["s1"]);
    expect((await app.request("/api/swaps/s1")).status).toBe(200);
    expect((await app.request("/api/swaps/zzz")).status).toBe(404);
  });

  it("controls the bot behind the page guard and maps its errors", async () => {
    const { app, bots } = build({ here: true });
    expect((await app.request("/api/bot/start", { method: "POST" })).status).toBe(403);
    const started = await app.request("/api/bot/start", { method: "POST", headers: guarded });
    expect(started.status).toBe(202);
    expect(((await started.json()) as { instance: { pid: number } }).instance.pid).toBe(55);

    const badStop = await app.request("/api/bot/stop", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ pid: "x" }),
    });
    expect(badStop.status).toBe(400);
    expect(bots.stop).not.toHaveBeenCalled();
    const stopped = await app.request("/api/bot/stop", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ pid: 55, drainTimeoutMs: 100 }),
    });
    expect(stopped.status).toBe(202);
    expect(bots.stop).toHaveBeenCalledWith(55, 100);
    const unknown = await app.request("/api/bot/stop", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ pid: 56 }),
    });
    expect(unknown.status).toBe(404);

    const restarted = await app.request("/api/bot/restart", { method: "POST", headers: guarded });
    expect(restarted.status).toBe(500);
    expect((await restarted.json()) as unknown).toMatchObject({ code: "start_failed", logTail: ["boom"] });

    expect((await app.request("/api/bot/instances/55", { method: "DELETE", headers: guarded })).status).toBe(204);
    expect((await app.request("/api/bot/instances/zero", { method: "DELETE", headers: guarded })).status).toBe(400);
    const overview = (await (await app.request("/api/bot")).json()) as BotOverview;
    expect(overview.here?.pid).toBe(55);
    expect(overview.here?.feed.handles).toEqual(["tesla"]);
    const log = (await (await app.request("/api/bot/log?pid=55&lines=2")).json()) as { lines: string[] };
    expect(log.lines).toEqual(["a", "b"]);
    expect(bots.logTail).toHaveBeenCalledWith(55, 2);
  });

  it("reads and writes settings with revision checks and the live guard", async () => {
    const { app } = build({ here: true });
    const initial = (await (await app.request("/api/settings")).json()) as SettingsView;
    expect(initial.settings).toMatchObject({ revision: 0, mode: "dry-run", imageSource: "reuse" });
    expect(initial.exists).toBe(false);
    expect(initial.applied).toMatchObject({ revision: 0, effectiveMode: "dry-run" });

    const saved = await app.request("/api/settings", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ revision: 0, patch: { mode: "paused", reuseMinAthMcap: 1 } }),
    });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as SettingsView).settings).toMatchObject({
      revision: 1,
      mode: "paused",
      reuseMinAthMcap: 1,
    });

    const stale = await app.request("/api/settings", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ revision: 0, patch: { mode: "dry-run" } }),
    });
    expect(stale.status).toBe(409);
    expect((await stale.json()) as unknown).toMatchObject({ code: "revision_conflict" });

    const live = await app.request("/api/settings", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ revision: 1, patch: { mode: "live" } }),
    });
    expect(live.status).toBe(400);
    expect((await live.json()) as unknown).toMatchObject({ code: "live_disabled" });

    const invalid = await app.request("/api/settings", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ revision: 1, patch: { bogus: 1 } }),
    });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()) as unknown).toMatchObject({ code: "invalid_settings" });

    const versions = await app.request("/api/settings", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ revision: 1, patch: { tickerSource: "company", pairSource: "namer" } }),
    });
    expect(versions.status).toBe(200);
    expect(((await versions.json()) as SettingsView).settings).toMatchObject({
      revision: 2,
      tickerSource: "company",
      pairSource: "namer",
      nameSource: "around-ticker",
    });
    const unknownVersion = await app.request("/api/settings", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ revision: 2, patch: { nameSource: "judge" } }),
    });
    expect(unknownVersion.status).toBe(400);
    expect((await app.request("/api/settings", { method: "PUT", body: "{}" })).status).toBe(403);
  });

  it("allows requesting live when the dashboard's own environment is live", async () => {
    const { app } = build({ envLive: true });
    const live = await app.request("/api/settings", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ revision: 0, patch: { mode: "live" } }),
    });
    expect(live.status).toBe(200);
    expect(((await live.json()) as SettingsView).settings.mode).toBe("live");
  });

  it("serves and edits the wallet's rules with etag checks and validation", async () => {
    const { app, rulesFile } = build();
    const view = (await (await app.request("/api/rules")).json()) as RulesView;
    expect(view.rules.map((r) => r.handle)).toEqual(["tesla", "nvidia"]);
    expect(view).toMatchObject({ account: WALLET, file: rulesFile });
    expect(view.resolved).toMatchObject({ ok: true });
    expect(view.pairs.some((p) => p.symbol === "TSLA")).toBe(true);

    const stale = await app.request("/api/rules", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ etag: "nope", defaults: null, rules: [] }),
    });
    expect(stale.status).toBe(409);

    const edited = await app.request("/api/rules", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({
        etag: view.etag,
        defaults: { maxPerHour: 2 },
        rules: [
          { ...view.rules[1], index: 1, cooldownMinutes: 4 },
          { ...view.rules[0], index: 0 },
        ],
      }),
    });
    expect(edited.status).toBe(200);
    const after = (await edited.json()) as RulesView;
    expect(after.rules.map((r) => r.handle)).toEqual(["nvidia", "tesla"]);
    expect(after.raw).toContain("# first");
    expect(after.raw).toContain("maxPerHour: 2");
    expect(after.etag).not.toBe(view.etag);

    const broken = await app.request("/api/rules", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({
        etag: after.etag,
        defaults: null,
        rules: [{ index: 0, type: "account", handle: "x", pair: "NOPE" }],
      }),
    });
    expect(broken.status).toBe(400);
    expect((await broken.json()) as unknown).toMatchObject({ code: "invalid_rules" });

    const raw = await app.request("/api/rules/raw", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ etag: after.etag, raw: "rules:\n  - { type: account, handle: a, pair: TSLA }\n" }),
    });
    expect(raw.status).toBe(200);
    expect(((await raw.json()) as RulesView).rules).toHaveLength(1);
    const badYaml = await app.request("/api/rules/raw", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ etag: "x", raw: "rules: [" }),
    });
    expect(badYaml.status).toBe(400);
    expect((await badYaml.json()) as unknown).toMatchObject({ code: "invalid_yaml" });
  });

  it("explains that the UI is not built instead of a blank 404", async () => {
    const { app } = build();
    const res = await app.request("/");
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("dashboard:build");
  });
});
