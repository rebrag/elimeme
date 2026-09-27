import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import type { CoinNamer, NamingOptions, Pairing } from "../src/brain/claude.js";
import { scenePrompt, type ImageService } from "../src/brain/images.js";
import { INTRO } from "../src/brain/namer-prompts.js";
import type { GmgnCoin, GmgnLogoFinder } from "../src/brain/reuse.js";
import type { Pair } from "../src/config/pairs.js";
import { DeployError, DeployService, MAX_FOUND_LOGOS } from "../src/dashboard/deploy.js";
import { DashboardStore } from "../src/dashboard/store.js";
import { TxQueue } from "../src/dashboard/txqueue.js";
import type { DeployRecord, Settings, TweetView } from "../src/dashboard/types.js";
import { LongApiError, type PreparedLaunch } from "../src/long/api.js";
import type { Clients } from "../src/long/chain.js";
import type { TweetEvent } from "../src/feed/types.js";
import { truthPost } from "./helpers/feed.js";

const WALLET = "0xD4A2F1679EAC382f13068d2e0b47D37FFc94B13F" as Address;
const TOKEN = "0xd3913e4AcEd9a4f73cEdfB479Cefd3DB9af31E18" as Address;
const pairs: Pair[] = [
  { symbol: "TSLA", name: "Tesla", kind: "stock", address: "0x322F0929c4625eD5bAd873c95208D54E1c003b2d", decimals: 18 },
  {
    symbol: "OPENAIx1L",
    name: "OpenAI",
    kind: "token",
    address: "0x1111111111111111111111111111111111111111",
    decimals: 18,
  },
  {
    symbol: "GONE",
    name: "Gone",
    kind: "stock",
    address: "0x3333333333333333333333333333333333333333",
    decimals: 18,
    available: false,
  },
];
const settings: Settings = {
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
  revision: 3,
  version: 1,
  updatedAt: null,
};
const tweet: TweetView = {
  version: 2,
  id: "2103989443711598610",
  url: "https://x.com/toly/status/2103989443711598610",
  text: "They Kant explain it",
  authorName: "toly",
  authorHandle: "toly",
  avatarUrl: "https://pbs.twimg.com/profile_images/1/t.jpg",
  verified: true,
  mediaUrls: ["https://pbs.twimg.com/media/one.jpg"],
  kind: "quote",
  createdAt: "2026-09-26T23:25:48.000Z",
  stats: { likes: 24, replies: 2, retweets: null, views: null },
  replyTo: null,
  parent: null,
  fetchedAt: "now",
  profile: null,
};
const prepared: PreparedLaunch = {
  to: "0x1111111111111111111111111111111111111111",
  data: "0x00ff",
  expectedAsset: TOKEN,
  deadline: 0,
};

function coin(over: Partial<GmgnCoin>): GmgnCoin {
  return {
    chain: "sol",
    address: "So11111111111111111111111111111111111111112",
    name: "Kant",
    symbol: "KANT",
    logo: "https://gmgn.ai/external-res/kant_v2.webp",
    ath_market_cap: 250_000,
    holder_count: 900,
    is_honeypot: false,
    launchpad: null,
    ...over,
  };
}

describe("DeployService", () => {
  let dir: string;
  let store: DashboardStore;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-deploy-"));
    store = new DashboardStore(dir);
    await store.load();
  });
  afterEach(async () => {
    await store.flush();
    await rm(dir, { recursive: true, force: true });
  });

  function harness(
    opts: {
      envLive?: boolean;
      taken?: string[];
      busy?: boolean;
      prepareError?: Error;
      coins?: GmgnCoin[];
      now?: () => number;
    } = {},
  ) {
    const api = {
      uploadImage: vi.fn(() => Promise.resolve("imgcid")),
      uploadMetadata: vi.fn(() => Promise.resolve("metacid")),
      prepareLaunch: vi.fn(() => (opts.prepareError ? Promise.reject(opts.prepareError) : Promise.resolve(prepared))),
      isAssetIndexed: vi.fn(() => Promise.resolve(true)),
    };
    const walletClient = { sendTransaction: vi.fn(() => Promise.resolve("0xabc")) };
    const receipt = {
      status: "success",
      gasUsed: 100n,
      effectiveGasPrice: 2n,
      blockNumber: 5n,
      transactionHash: "0xabc",
    };
    const publicClient = {
      waitForTransactionReceipt: vi.fn(() => Promise.resolve(receipt)),
      getTransactionReceipt: vi.fn(() => Promise.resolve(receipt)),
    };
    const coinIdea = vi.fn((_t: TweetEvent, pairing: Pairing, _opts: NamingOptions) =>
      Promise.resolve({
        idea: {
          candidates: [{ ticker: "KANT", name: "Kant Explain", imagePrompt: "A philosopher shrugging" }],
          keyword: "kant",
        },
        pair: pairing.mode === "fixed" ? pairing.pair : pairing.choices[1],
        pairOutcome: pairing.mode === "fixed" ? "rule" : "chosen",
        pick: pairing.mode === "fixed" ? null : "OPENAIx1L",
      }),
    );
    const brain = { coinIdea } as unknown as CoinNamer;
    const generateFresh = vi.fn(() =>
      Promise.resolve({
        bytes: new Uint8Array([9]),
        mime: "image/png",
        filename: "x.png",
        source: "generated" as const,
      }),
    );
    const images = {
      canGenerate: true,
      download: vi.fn((url: string) =>
        url.endsWith("/nope")
          ? Promise.reject(new Error("image download 404"))
          : Promise.resolve({
              bytes: new Uint8Array([1, 2, 3]),
              mime: url.endsWith(".txt") ? "text/plain" : "image/jpeg",
              filename: "tweet.jpg",
              source: "tweet" as const,
            }),
      ),
      generateFresh,
    } as unknown as ImageService;
    const reuse = {
      searchAll: vi.fn(() => Promise.resolve({ queries: ["kant"], coins: opts.coins ?? [] })),
      download: vi.fn((url: string) => Promise.resolve({ bytes: new Uint8Array([7, 7]), mime: "image/webp", url })),
    } as unknown as GmgnLogoFinder;
    const portfolio = { invalidate: vi.fn() };
    const chainLaunches = { launches: vi.fn(() => Promise.resolve([])) };
    const spend = { outcome: vi.fn() };
    const service = new DeployService({
      clients: { account: { address: WALLET }, walletClient, publicClient } as unknown as Clients,
      api,
      privy: { getAccessToken: () => Promise.resolve("token") },
      factory: {
        availability: (t: string[]) => Promise.resolve(new Map(t.map((x) => [x, !(opts.taken ?? []).includes(x)]))),
      },
      brain,
      images,
      reuse,
      tweets: { get: (id: string) => Promise.resolve(id === tweet.id ? tweet : null) },
      feed: { post: (id: string) => (id === truthPost.id ? truthPost : undefined) },
      store,
      portfolio,
      chainLaunches,
      spend,
      pairs,
      cacheDir: dir,
      envLive: opts.envLive ?? false,
      queue: new TxQueue(),
      settings: () => Promise.resolve(settings),
      liveBots: () => Promise.resolve(opts.busy ? [{ pid: 9, inFlight: 1 }] : [{ pid: 9, inFlight: 0 }]),
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      recheckAfterMs: 1000,
      ...(opts.now ? { now: opts.now } : {}),
    });
    /** Waits for the background launch to settle. */
    const settled = async (id: string): Promise<DeployRecord> => {
      for (let i = 0; i < 400; i++) {
        const r = await service.get(id);
        if (r && r.status !== "pending") return r;
        await new Promise((res) => setTimeout(res, 10));
      }
      throw new Error("deploy never settled");
    };
    return {
      service,
      api,
      walletClient,
      publicClient,
      coinIdea,
      generateFresh,
      reuse,
      portfolio,
      chainLaunches,
      spend,
      settled,
    };
  }

  const code = async (p: Promise<unknown>): Promise<string> => {
    try {
      await p;
      return "ok";
    } catch (err) {
      if (err instanceof DeployError) return `${err.status} ${err.code}`;
      throw err;
    }
  };

  it("checks a ticker the way the factory sees it and suggests free suffixed forms", async () => {
    const h = harness({ taken: ["PINK", "PINKX"] });
    expect(await h.service.checkTicker("$pi-nk!")).toEqual({
      input: "$pi-nk!",
      normalized: "PINK",
      available: false,
      reason: "taken",
      suggestions: ["PINKXX", "PINKXXX", "PINKIO", "PINKAI"],
    });
    expect(await h.service.checkTicker("blue")).toMatchObject({ normalized: "BLUE", available: true, reason: null });
    expect(await h.service.checkTicker("123")).toMatchObject({ normalized: null, available: false, reason: "invalid" });
  });

  it("asks the namer against a fixed pair, or lets it choose", async () => {
    const h = harness();
    const fixed = await h.service.ideas(tweet.id, "tsla");
    expect(fixed).toMatchObject({ tweetId: tweet.id, pair: "TSLA", pairOutcome: "rule", keyword: "kant" });
    expect(fixed.candidates[0]?.ticker).toBe("KANT");
    // The page can show exactly what the namer was sent: the settings' model, the composed system prompt, the message.
    expect(fixed.prompt.model).toBe("claude-sonnet-5");
    expect(fixed.prompt.system.startsWith(INTRO)).toBe(true);
    expect(fixed.prompt.system).not.toContain("Choosing the pair");
    expect(fixed.prompt.user).toBe(
      `Tweet by @toly (toly):\n"""They Kant explain it"""\nThe tweet has 1 image(s).\nPaired stock: TSLA (Tesla).`,
    );
    const chosen = await h.service.ideas(tweet.id);
    expect(chosen).toMatchObject({ pair: "OPENAIx1L", pairOutcome: "chosen" });
    expect(chosen.prompt.system).toContain("Choosing the pair");
    expect(chosen.prompt.system).toContain("- OPENAIx1L: OpenAI");
    expect(chosen.prompt.user).toContain("Pair: choose it from the list");
    const calls = h.coinIdea.mock.calls;
    // The unavailable pair is never offered, and the call is booked to the tweet as a manual launch.
    const second = calls[1]?.[1];
    expect(second?.mode === "namer" ? second.choices.map((p) => p.symbol) : []).toEqual(["TSLA", "OPENAIx1L"]);
    expect(calls[0]?.[2]?.tag).toEqual({ tweetId: tweet.id, handle: "toly", ruleId: "manual", dryRun: true });
    expect(await code(h.service.ideas("1"))).toBe("404 tweet_unavailable");
    expect(await code(h.service.ideas(tweet.id, "GONE"))).toBe("400 unknown_pair");
  });

  it("deploys a post from another platform through the feed, with the platform as the social link", async () => {
    const h = harness();
    const ideas = await h.service.ideas(truthPost.id, "TSLA");
    expect(ideas.tweetId).toBe(truthPost.id);
    expect(ideas.prompt.user).toContain(`Tweet by @realdonaldtrump (Donald J. Trump):`);
    expect(h.coinIdea.mock.calls[0]?.[0]).toMatchObject({ id: truthPost.id, platform: "truth", kind: "external" });
    const staged = await h.service.stageUpload({ bytes: new Uint8Array([1]), mime: "image/png" });
    const record = await h.service.start({
      tweetId: truthPost.id,
      name: "Steel",
      ticker: "STEEL",
      pair: "TSLA",
      imageId: staged.id,
    });
    expect(record).toMatchObject({ platform: "truth", tweetUrl: truthPost.url, handle: "realdonaldtrump" });
    await vi.waitFor(async () => expect((await h.service.get(record.id))?.status).toBe("confirmed"));
    expect(h.api.uploadMetadata).toHaveBeenCalledWith(
      expect.objectContaining({ socialLinks: [{ label: "Truth Social", url: truthPost.url }] }),
    );
    // A post neither X nor the feed knows is refused with a readable reason.
    expect(await code(h.service.ideas("not-in-feed"))).toBe("404 tweet_unavailable");
  });

  it("stages a picture from a URL and serves it back, refusing what is not an https image", async () => {
    const h = harness();
    const staged = await h.service.stageUrl("https://pbs.twimg.com/media/one.jpg", "tweet");
    expect(staged).toMatchObject({ source: "tweet", mime: "image/jpeg", bytes: 3, borrowed: null });
    expect(staged.url).toBe(`/api/deploy/images/${staged.id}`);
    const served = await h.service.image(staged.id);
    expect(served?.mime).toBe("image/jpeg");
    expect([...(served?.bytes ?? [])]).toEqual([1, 2, 3]);
    expect(await h.service.image("not-an-id")).toBeNull();
    expect(await code(h.service.stageUrl("http://pbs.twimg.com/media/one.jpg", "tweet"))).toBe("400 invalid_url");
    expect(await code(h.service.stageUrl("https://pbs.twimg.com/media/nope", "tweet"))).toBe("502 download_failed");
    expect(await code(h.service.stageUrl("https://pbs.twimg.com/media/one.txt", "url"))).toBe("422 bad_image");
    expect(await code(h.service.stageUpload({ bytes: new Uint8Array(0), mime: "image/png" }))).toBe("422 bad_image");
  });

  it("draws a picture with the image model for the coin's pair", async () => {
    const h = harness();
    const staged = await h.service.stageGenerated(tweet.id, "A philosopher shrugging", "TSLA");
    expect(staged).toMatchObject({ source: "generated", mime: "image/png", bytes: 1 });
    // The picture remembers the full prompt it was drawn from, the same text `generateFresh` composes.
    expect(staged.generated).toEqual({ model: "gpt-image-1", prompt: scenePrompt("A philosopher shrugging", "Tesla") });
    expect(staged.generated?.prompt).toContain("A philosopher shrugging. Playful internet meme style");
    expect(JSON.parse(await readFile(join(dir, "deploy", `${staged.id}.json`), "utf8"))).toMatchObject({
      generated: staged.generated,
    });
    expect(h.generateFresh).toHaveBeenCalledWith("A philosopher shrugging", "Tesla", tweet.id, 40_000, {
      tweetId: tweet.id,
      handle: "toly",
      ruleId: "manual",
      dryRun: true,
    });
  });

  it("finds several unique gmgn logos named like the coin, best first, and copies each one", async () => {
    const coins = [
      coin({
        address: "a",
        name: "Kant",
        symbol: "KANT",
        ath_market_cap: 100_000,
        logo: "https://gmgn.ai/external-res/a.webp",
      }),
      coin({
        address: "b",
        name: "Kant Explain",
        symbol: "KE",
        ath_market_cap: 900_000,
        logo: "https://gmgn.ai/external-res/b.webp",
      }),
      coin({
        address: "c",
        name: "Kant",
        symbol: "KANT",
        ath_market_cap: 50_000,
        logo: "https://gmgn.ai/external-res/a.webp",
      }),
      coin({ address: "d", name: "Something Else", symbol: "ELSE", logo: "https://gmgn.ai/external-res/d.webp" }),
      coin({
        address: "e",
        name: "Kant",
        symbol: "KANT",
        ath_market_cap: 1_000,
        logo: "https://gmgn.ai/external-res/e.webp",
      }),
      ...Array.from({ length: 12 }, (_, i) =>
        coin({
          address: `f${i}`,
          name: "Kant",
          symbol: "KANT",
          ath_market_cap: 30_000 + i,
          logo: `https://gmgn.ai/external-res/f${i}.webp`,
        }),
      ),
    ];
    const h = harness({ coins });
    const found = await h.service.stageLogos(tweet.id, "Kant Explain", "kant");
    expect(found).toHaveLength(MAX_FOUND_LOGOS);
    expect(found.map((f) => f.borrowed?.address).slice(0, 2)).toEqual(["b", "a"]);
    expect(found.every((f) => f.source === "found" && f.mime === "image/webp")).toBe(true);
    expect(new Set(found.map((f) => f.borrowed?.logoUrl)).size).toBe(found.length);
    expect(found[0]?.borrowed).toMatchObject({
      name: "Kant Explain",
      tier: "name",
      ticker: "KANT",
      athMarketCapUsd: 900_000,
    });
    expect(await h.service.image(found[0]!.id)).not.toBeNull();
    expect(await code(h.service.stageLogos(tweet.id, "Kant", "12"))).toBe("400 invalid_ticker");
  });

  it("refuses a launch it cannot make, with a code for each reason", async () => {
    const h = harness({ taken: ["TAKEN"] });
    const staged = await h.service.stageUpload({ bytes: new Uint8Array([1]), mime: "image/png" });
    const req = { tweetId: tweet.id, name: "Kant Explain", ticker: "KANT", pair: "TSLA", imageId: staged.id };
    expect(await code(h.service.start({ ...req, ticker: "12" }))).toBe("400 invalid_ticker");
    expect(await code(h.service.start({ ...req, name: " " }))).toBe("400 invalid_name");
    expect(await code(h.service.start({ ...req, name: "x".repeat(41) }))).toBe("400 invalid_name");
    expect(await code(h.service.start({ ...req, website: "ftp://x" }))).toBe("400 invalid_website");
    expect(await code(h.service.start({ ...req, pair: "GONE" }))).toBe("400 unknown_pair");
    expect(await code(h.service.start({ ...req, imageId: "00000000-0000-4000-8000-000000000000" }))).toBe(
      "404 unknown_image",
    );
    expect(await code(h.service.start({ ...req, tweetId: "1" }))).toBe("404 tweet_unavailable");
    expect(await code(h.service.start({ ...req, ticker: "taken" }))).toBe("409 ticker_taken");
    const busy = harness({ busy: true });
    expect(await code(busy.service.start(req))).toBe("409 bot_busy");
    expect(h.api.uploadImage).not.toHaveBeenCalled();
  });

  it("runs a dry run through the uploads and the preparation, and refuses a second launch of the same ticker meanwhile", async () => {
    const h = harness();
    // The upload takes a moment, so the second request below meets a launch still in flight.
    h.api.uploadImage.mockImplementationOnce(() => new Promise((r) => setTimeout(() => r("imgcid"), 40)));
    const staged = await h.service.stageUpload({ bytes: new Uint8Array([1]), mime: "image/png" });
    const record = await h.service.start({
      tweetId: tweet.id,
      name: "  Kant Explain ",
      ticker: "kant",
      pair: "tsla",
      imageId: staged.id,
      website: "https://kant.example",
    });
    expect(record).toMatchObject({
      status: "pending",
      step: "queued",
      name: "Kant Explain",
      ticker: "KANT",
      pairSymbol: "TSLA",
      dryRun: true,
    });
    expect(record.image).toEqual({ id: staged.id, source: "upload", borrowed: null });
    try {
      await h.service.start({ tweetId: tweet.id, name: "Again", ticker: "KANT", pair: "TSLA", imageId: staged.id });
      expect.fail("a second launch of the ticker went through");
    } catch (err) {
      expect(err).toBeInstanceOf(DeployError);
      expect((err as DeployError).code).toBe("deploy_pending");
      expect((err as DeployError).deploy?.id).toBe(record.id);
    }
    const done = await h.settled(record.id);
    expect(done).toMatchObject({
      status: "confirmed",
      step: "done",
      txHash: null,
      tokenAddress: TOKEN,
      imageCid: "imgcid",
      metadataCid: "metacid",
      gasWei: null,
      error: null,
    });
    expect(h.api.uploadMetadata).toHaveBeenCalledWith({
      name: "Kant Explain",
      description: `Launched the moment @toly tweeted. ${tweet.url}`,
      feeReceiver: WALLET,
      imageHash: "ipfs://imgcid",
      socialLinks: [
        { label: "X", url: tweet.url },
        { label: "Website", url: "https://kant.example" },
      ],
    });
    expect(h.walletClient.sendTransaction).not.toHaveBeenCalled();
    expect(h.spend.outcome).toHaveBeenCalledWith(tweet.id, "launched", "Kant Explain ($KANT)", true);
    expect(h.portfolio.invalidate).not.toHaveBeenCalled();
    expect((await h.service.list()).map((d) => d.id)).toEqual([record.id]);
    await store.flush();
    const raw = JSON.parse(await readFile(join(dir, "dashboard.json"), "utf8")) as { deploys: DeployRecord[] };
    expect(raw.deploys[0]?.status).toBe("confirmed");
  });

  it("sends the transaction when the dashboard is live, then asks the chain scan and the portfolio to look again", async () => {
    const h = harness({ envLive: true });
    const staged = await h.service.stageUpload({ bytes: new Uint8Array([1]), mime: "image/png" });
    const record = await h.service.start({
      tweetId: tweet.id,
      name: "Kant Explain",
      ticker: "KANT",
      pair: "TSLA",
      imageId: staged.id,
    });
    expect(record.dryRun).toBe(false);
    const done = await h.settled(record.id);
    expect(done).toMatchObject({
      status: "confirmed",
      step: "done",
      txHash: "0xabc",
      gasWei: "200",
      tokenAddress: TOKEN,
    });
    expect(h.walletClient.sendTransaction).toHaveBeenCalledWith({
      account: { address: WALLET },
      to: prepared.to,
      data: prepared.data,
      value: 0n,
    });
    expect(h.portfolio.invalidate).toHaveBeenCalledTimes(1);
    expect(h.chainLaunches.launches).toHaveBeenCalledWith("revalidate");
    expect(h.spend.outcome).toHaveBeenCalledWith(tweet.id, "launched", "Kant Explain ($KANT)", false);
  });

  it("turns long.xyz's one-a-minute limit into a sentence and books the failure", async () => {
    const h = harness({ prepareError: new LongApiError("Only 1 launch preparation per 60 seconds", 429, null) });
    const staged = await h.service.stageUpload({ bytes: new Uint8Array([1]), mime: "image/png" });
    const record = await h.service.start({
      tweetId: tweet.id,
      name: "Kant Explain",
      ticker: "KANT",
      pair: "TSLA",
      imageId: staged.id,
    });
    const done = await h.settled(record.id);
    expect(done.status).toBe("failed");
    expect(done.step).toBe("upload-metadata");
    expect(done.error).toMatch(/one launch preparation a minute/);
    expect(h.spend.outcome).toHaveBeenCalledWith(tweet.id, "failed", done.error, true);
  });

  it("settles a launch the server was restarted in the middle of", async () => {
    let t = Date.parse("2026-09-27T00:00:00.000Z");
    const h = harness({ now: () => t });
    const base: DeployRecord = {
      id: "orphan",
      tweetId: tweet.id,
      tweetUrl: tweet.url,
      platform: "x",
      handle: "toly",
      name: "Kant",
      ticker: "KANT",
      pairSymbol: "TSLA",
      numeraire: pairs[0]!.address as Address,
      image: { id: "00000000-0000-4000-8000-000000000000", source: "upload", borrowed: null },
      website: null,
      description: "d",
      dryRun: false,
      status: "pending",
      step: "prepare",
      startedAt: new Date(t).toISOString(),
      finishedAt: null,
      imageCid: null,
      metadataCid: null,
      txHash: null,
      tokenAddress: TOKEN,
      gasWei: null,
      error: null,
    };
    store.upsertDeploy(base);
    store.upsertDeploy({ ...base, id: "sent", step: "broadcast", txHash: "0xabc" });
    // Too soon: still pending.
    expect((await h.service.get("orphan"))?.status).toBe("pending");
    t += 2000;
    expect(await h.service.get("orphan")).toMatchObject({
      status: "failed",
      error: "Interrupted before the transaction was sent",
    });
    expect(await h.service.get("sent")).toMatchObject({ status: "confirmed", step: "done", gasWei: "200" });
  });
});
