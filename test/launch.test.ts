import pino from "pino";
import { describe, expect, it } from "vitest";
import { Launcher, LaunchSkipped, type LaunchDeps, type LaunchSettings } from "../src/long/launch.js";
import { NO_IMAGE, type CoinIdea, type CoinNamer, type ImageCheck } from "../src/brain/claude.js";
import type { ImageBytes, ImageService } from "../src/brain/images.js";
import type { ReuseTarget } from "../src/brain/reuse.js";
import { resolveRules } from "../src/config/rules.js";
import type { Pair } from "../src/config/pairs.js";
import type { BorrowedLogo } from "../src/dashboard/types.js";
import type { ParentTweet, TweetEvent } from "../src/feed/types.js";
import type { Clients } from "../src/long/chain.js";
import type { LongApi, PreparedLaunch } from "../src/long/api.js";
import type { PrivySession } from "../src/long/privy.js";

const pairs: Pair[] = [
  { symbol: "TSLA", name: "Tesla", kind: "stock", address: "0x322F0929c4625eD5bAd873c95208D54E1c003b2d", decimals: 18 },
];

const cfg = resolveRules(
  {
    rules: [
      { type: "account", handle: "realdonaldtrump", pair: "TSLA", keyword: "eagle", requireMeme: true, image: "tweet" },
      {
        type: "account",
        handle: "elonmusk",
        pair: "TSLA",
        keyword: "cybertruck",
        includeReplies: true,
        image: "generate",
      },
      { type: "account", handle: "tesla", pair: "TSLA", keyword: "cybertruck" },
      { type: "account", handle: "nvidia", pair: "TSLA", keyword: "gpu", image: "reuse" },
    ],
  },
  pairs,
);
const [trump, elon, tesla, nvidia] = cfg.rules as [
  (typeof cfg.rules)[number],
  (typeof cfg.rules)[number],
  (typeof cfg.rules)[number],
  (typeof cfg.rules)[number],
];

const idea: CoinIdea = {
  name: "Out Of This World",
  ticker: "OOTW",
  alternates: ["WORLD", "OUTW", "OTW"],
  keyword: "rocket",
  imagePrompt: "A cartoon rocket wearing sunglasses",
};

const parentPost: ParentTweet = {
  id: "77",
  url: "https://x.com/tyler/status/77",
  authorHandle: "tyler",
  authorName: "Tyler",
  text: "Should we go to Mars?",
  mediaUrls: ["https://pbs.twimg.com/media/mars.jpg"],
};

function tweet(over: Partial<TweetEvent>): TweetEvent {
  const now = new Date();
  return {
    id: "1",
    url: "https://x.com/a/status/1",
    authorHandle: "tesla",
    authorName: "Tesla",
    text: "hello",
    mediaUrls: [],
    kind: "original",
    createdAt: now,
    receivedAt: now,
    raw: null,
    ...over,
  };
}

const REUSE_QUERIES = ["ootw", "outofthisworld", "world"];
/** A ticker-tier hit on the alternate WORLD, which a reuse launch must then launch under. */
const BORROWED: BorrowedLogo = {
  chain: "sol",
  address: "So11111111111111111111111111111111111111112",
  name: "World",
  symbol: "WORLD",
  tier: "ticker",
  ticker: "WORLD",
  athMarketCapUsd: 250_000,
  holders: 900,
  logoUrl: "https://gmgn.ai/external-res/world_v2.webp",
};

function bytes(source: ImageBytes["source"], filename = `${source}.png`): ImageBytes {
  return { bytes: new Uint8Array([1]), mime: "image/png", filename, source };
}

interface Harness {
  launcher: Launcher;
  calls: string[];
  namedTweets: TweetEvent[];
  /** The free ticker list each reuse search was given. */
  freeSeen: string[][];
  /** The ticker of each launch prepared with long.xyz. */
  preparedTickers: string[];
}

function harness(opts: {
  check?: ImageCheck;
  cached?: boolean;
  generateFails?: boolean;
  remixFails?: boolean;
  parent?: ParentTweet;
  canGenerate?: boolean;
  reuseMiss?: boolean;
  /** The reuse hit is a same-name coin, so it names no ticker. */
  reuseSameName?: boolean;
  /** Tickers the chain reports taken. */
  taken?: string[];
  settings?: Partial<LaunchSettings>;
}): Harness {
  const calls: string[] = [];
  const namedTweets: TweetEvent[] = [];
  const freeSeen: string[][] = [];
  const preparedTickers: string[] = [];
  const brain: CoinNamer = {
    coinIdea: (t) => {
      calls.push("coinIdea");
      namedTweets.push(t);
      return Promise.resolve(idea);
    },
    inspectImage: (image) => {
      calls.push(`inspect:${image.filename}`);
      return Promise.resolve(opts.check ?? NO_IMAGE);
    },
  };
  const images = {
    canGenerate: opts.canGenerate ?? true,
    download: (url: string) => {
      calls.push(`download:${url}`);
      return Promise.resolve(bytes("tweet", "tweet.jpg"));
    },
    cached: (keyword: string) => {
      calls.push(`cached:${keyword}`);
      return Promise.resolve(opts.cached === false ? undefined : bytes("cached"));
    },
    generate: (keyword: string) => {
      calls.push(`generate:${keyword}`);
      return Promise.resolve(bytes("generated"));
    },
    generateFresh: (scene: string, _pair: string, tweetId: string) => {
      calls.push(`fresh:${tweetId}:${scene}`);
      return opts.generateFails ? Promise.reject(new Error("boom")) : Promise.resolve(bytes("generated"));
    },
    remix: (scene: string, _pair: string, ref: ImageBytes, tweetId: string) => {
      calls.push(`remix:${tweetId}:${ref.filename}:${scene}`);
      return opts.remixFails ? Promise.reject(new Error("moderation")) : Promise.resolve(bytes("remixed"));
    },
    fromFile: () => Promise.resolve(bytes("fallback")),
  } as unknown as ImageService;
  const prepared = { to: "0x1", data: "0x00", expectedAsset: "0x2", deadline: 0 } as unknown as PreparedLaunch;
  const deps: LaunchDeps = {
    clients: { account: { address: "0xabc" } } as unknown as Clients,
    api: {
      uploadImage: () => Promise.resolve("imgcid"),
      uploadMetadata: () => Promise.resolve("metacid"),
      prepareLaunch: (req: { ticker: string }) => {
        preparedTickers.push(req.ticker);
        return Promise.resolve(prepared);
      },
      isAssetIndexed: () => Promise.resolve(true),
    } as unknown as LongApi,
    privy: { getAccessToken: () => Promise.resolve("token") } as unknown as PrivySession,
    factory: {
      availability: (t: string[]) => Promise.resolve(new Map(t.map((x) => [x, !(opts.taken ?? []).includes(x)]))),
    },
    brain,
    images,
    reuse: {
      findLogo: async (target: ReuseTarget, tweetId: string) => {
        calls.push(`reuse:${tweetId}:${target.name}`);
        // The real finder never throws: a failed chain check is a miss there, and the launcher reports the failure.
        const free = await target.free.catch(() => []);
        freeSeen.push(free);
        if (opts.reuseMiss || free.length === 0) return { queries: REUSE_QUERIES, borrowed: null };
        const borrowed = opts.reuseSameName ? { ...BORROWED, tier: "name" as const, ticker: null } : BORROWED;
        return { image: bytes("reused", "1.webp"), queries: REUSE_QUERIES, borrowed };
      },
    },
    parents: {
      fetch: (id: string) => {
        calls.push(`parent:${id}`);
        return Promise.resolve(opts.parent);
      },
    },
    log: pino({ level: "silent" }),
    settings: () => ({
      live: false,
      imageSource: "rules",
      reuseMissPolicy: "fallback",
      liveImageTimeoutMs: 1000,
      generateImageTimeoutMs: 1000,
      ...opts.settings,
    }),
  };
  return { launcher: new Launcher(deps), calls, namedTweets, freeSeen, preparedTickers };
}

const ALL_CANDIDATES = ["OOTW", "WORLD", "OUTW", "OTW", "OOTWX", "OOTWXX", "OOTWXXX", "OOTWIO", "OOTWAI", "OOTWCOIN"];

describe("Launcher ticker choice", () => {
  it("launches under the free ticker whose proven coin lent the logo, even when the primary is free", async () => {
    const h = harness({});
    const r = await h.launcher.launch(tweet({ authorHandle: "nvidia" }), nvidia);
    expect(h.freeSeen).toEqual([ALL_CANDIDATES]);
    expect(r.ticker).toBe("WORLD");
    expect(h.preparedTickers).toEqual(["WORLD"]);
    expect(r.image.reuse?.borrowed?.ticker).toBe("WORLD");
  });

  it("only offers the reuse search the tickers still free on chain", async () => {
    const h = harness({ taken: ["OOTW", "OTW"] });
    const r = await h.launcher.launch(tweet({ authorHandle: "nvidia" }), nvidia);
    expect(h.freeSeen).toEqual([ALL_CANDIDATES.filter((t) => t !== "OOTW" && t !== "OTW")]);
    expect(r.ticker).toBe("WORLD");
  });

  it("takes the first free ticker when the reuse search misses", async () => {
    const h = harness({ reuseMiss: true, taken: ["OOTW", "WORLD"] });
    const r = await h.launcher.launch(tweet({ authorHandle: "nvidia" }), nvidia);
    expect(r.ticker).toBe("OUTW");
    expect(r.image.source).toBe("cached");
    expect(h.preparedTickers).toEqual(["OUTW"]);
  });

  it("keeps the first free ticker on a same-name hit, whatever the coin's own symbol", async () => {
    const h = harness({ reuseSameName: true, taken: ["OOTW", "WORLD"] });
    const r = await h.launcher.launch(tweet({ authorHandle: "nvidia" }), nvidia);
    expect(r.ticker).toBe("OUTW");
    expect(r.image.reuse?.borrowed).toMatchObject({ symbol: "WORLD", tier: "name", ticker: null });
  });

  it("takes the first free ticker on every other mode without consulting the logo", async () => {
    const h = harness({ taken: ["OOTW"] });
    const r = await h.launcher.launch(tweet({ authorHandle: "elonmusk", id: "42" }), elon);
    expect(r.ticker).toBe("WORLD");
    expect(h.freeSeen).toEqual([]);
    expect(h.calls).toEqual(["coinIdea", "fresh:42:A cartoon rocket wearing sunglasses"]);
  });

  it("fails the launch, not just the reuse search, when every ticker is taken", async () => {
    const h = harness({ taken: ALL_CANDIDATES, settings: { reuseMissPolicy: "skip" } });
    await expect(h.launcher.launch(tweet({ authorHandle: "nvidia" }), nvidia)).rejects.toThrow(/all ticker candidates/);
    expect(h.preparedTickers).toEqual([]);
  });
});

describe("Launcher image policy", () => {
  it("skips a requireMeme rule when the picture is not a meme, before naming anything", async () => {
    const h = harness({ check: { isAnimal: false, animal: null, isMeme: false } });
    const t = tweet({ authorHandle: "realdonaldtrump", mediaUrls: ["https://pbs.twimg.com/media/podium.jpg"] });
    await expect(h.launcher.launch(t, trump)).rejects.toBeInstanceOf(LaunchSkipped);
    expect(h.calls).toEqual(["download:https://pbs.twimg.com/media/podium.jpg", "inspect:tweet.jpg"]);
  });

  it("uses the meme itself as the coin image on an image: tweet rule", async () => {
    const h = harness({ check: { isAnimal: false, animal: null, isMeme: true } });
    const t = tweet({ authorHandle: "realdonaldtrump", mediaUrls: ["https://pbs.twimg.com/media/meme.jpg"] });
    const r = await h.launcher.launch(t, trump);
    expect(r.dryRun).toBe(true);
    expect(r.image.source).toBe("tweet");
    expect(h.calls).toContain("download:https://pbs.twimg.com/media/meme.jpg");
    expect(h.calls.some((c) => c.startsWith("cached:"))).toBe(false);
  });

  it("hydrates a reply's parent, names the coin with it, and remixes the parent's picture", async () => {
    const h = harness({ parent: parentPost });
    const t = tweet({
      authorHandle: "elonmusk",
      text: "Yes",
      kind: "reply",
      parent: { ...parentPost, text: "", mediaUrls: [] },
    });
    const r = await h.launcher.launch(t, elon);
    expect(r.image.source).toBe("remixed");
    expect(h.calls).toEqual([
      "parent:77",
      "coinIdea",
      "download:https://pbs.twimg.com/media/mars.jpg",
      "remix:1:tweet.jpg:A cartoon rocket wearing sunglasses",
    ]);
    expect(h.namedTweets[0]?.parent?.text).toBe("Should we go to Mars?");
  });

  it("draws a fresh scene for a generate rule without pictures and never consults the cache first", async () => {
    const h = harness({});
    const r = await h.launcher.launch(tweet({ authorHandle: "elonmusk", id: "42" }), elon);
    expect(r.image.source).toBe("generated");
    expect(h.calls).toEqual(["coinIdea", "fresh:42:A cartoon rocket wearing sunglasses"]);
  });

  it("falls back from a failed remix to a fresh scene, then to the cached keyword picture", async () => {
    const h = harness({ remixFails: true, generateFails: true });
    const t = tweet({ authorHandle: "elonmusk", id: "9", mediaUrls: ["https://pbs.twimg.com/media/face.jpg"] });
    const r = await h.launcher.launch(t, elon);
    expect(r.image.source).toBe("cached");
    expect(h.calls.filter((c) => c.startsWith("generate:"))).toEqual([]);
    expect(h.calls.slice(-1)).toEqual(["cached:cybertruck"]);
  });

  it("keeps the animal-photo shortcut and cached picture for default rules", async () => {
    const animal = harness({ check: { isAnimal: true, animal: "dog", isMeme: false } });
    const withDog = tweet({ mediaUrls: ["https://pbs.twimg.com/media/dog.jpg"] });
    expect((await animal.launcher.launch(withDog, tesla)).image.source).toBe("tweet");

    const plain = harness({});
    const r = await plain.launcher.launch(tweet({}), tesla);
    expect(r.image.source).toBe("cached");
    expect(plain.calls).toEqual(["coinIdea", "cached:cybertruck"]);
  });

  it("copies an existing gmgn logo on a reuse rule", async () => {
    const h = harness({});
    const r = await h.launcher.launch(tweet({ authorHandle: "nvidia" }), nvidia);
    expect(r.image).toEqual({
      mode: "reuse",
      source: "reused",
      reuse: { queries: REUSE_QUERIES, borrowed: BORROWED },
    });
    expect(h.calls).toEqual(["coinIdea", "reuse:1:Out Of This World"]);
  });

  it("falls back to the cached keyword picture when nothing on gmgn matches, keeping the words it tried", async () => {
    const h = harness({ reuseMiss: true });
    const r = await h.launcher.launch(tweet({ authorHandle: "nvidia" }), nvidia);
    expect(r.image).toEqual({ mode: "reuse", source: "cached", reuse: { queries: REUSE_QUERIES, borrowed: null } });
    expect(h.calls).toEqual(["coinIdea", "reuse:1:Out Of This World", "cached:gpu"]);
  });

  it("records no reuse search on other modes", async () => {
    const h = harness({});
    const r = await h.launcher.launch(tweet({ authorHandle: "elonmusk", id: "42" }), elon);
    expect(r.image).toEqual({ mode: "generate", source: "generated", reuse: null });
  });

  it("never spends a vision call or takes the animal shortcut on a reuse rule", async () => {
    const h = harness({ check: { isAnimal: true, animal: "dog", isMeme: false } });
    const t = tweet({ authorHandle: "nvidia", mediaUrls: ["https://pbs.twimg.com/media/dog.jpg"] });
    const r = await h.launcher.launch(t, nvidia);
    expect(r.image.source).toBe("reused");
    expect(r.image.mode).toBe("reuse");
    expect(h.calls).toEqual(["download:https://pbs.twimg.com/media/dog.jpg", "coinIdea", "reuse:1:Out Of This World"]);
  });
});

describe("Launcher global image override", () => {
  it("sends every rule to the gmgn search when the override is reuse, even a generate rule with a picture", async () => {
    const h = harness({ settings: { imageSource: "reuse" } });
    const t = tweet({ authorHandle: "elonmusk", id: "5", mediaUrls: ["https://pbs.twimg.com/media/face.jpg"] });
    const r = await h.launcher.launch(t, elon);
    expect(r.image.mode).toBe("reuse");
    expect(r.image.source).toBe("reused");
    // The keyword hint is back on, since the idea no longer steers a drawing.
    expect(h.calls).toEqual(["download:https://pbs.twimg.com/media/face.jpg", "coinIdea", "reuse:5:Out Of This World"]);
    expect(h.calls.some((c) => c.startsWith("remix:") || c.startsWith("fresh:"))).toBe(false);
  });

  it("skips the launch on a gmgn miss under the skip policy, before any upload", async () => {
    const h = harness({ reuseMiss: true, settings: { imageSource: "reuse", reuseMissPolicy: "skip" } });
    await expect(h.launcher.launch(tweet({ authorHandle: "tesla" }), tesla)).rejects.toBeInstanceOf(LaunchSkipped);
    await expect(h.launcher.launch(tweet({ authorHandle: "tesla" }), tesla)).rejects.toThrow(/no proven gmgn/);
    expect(h.calls.filter((c) => c.startsWith("cached:") || c.startsWith("generate:"))).toEqual([]);
  });

  it("falls through to the cached keyword picture on a miss under the fallback policy", async () => {
    const h = harness({ reuseMiss: true, settings: { imageSource: "reuse", reuseMissPolicy: "fallback" } });
    const r = await h.launcher.launch(tweet({ authorHandle: "tesla" }), tesla);
    expect(r.image.source).toBe("cached");
    expect(h.calls).toEqual(["coinIdea", "reuse:1:Out Of This World", "cached:cybertruck"]);
  });

  it("keeps each rule's own mode when the override is rules, and honours the live flag per launch", async () => {
    let live = false;
    const h = harness({ settings: { imageSource: "rules" } });
    const deps = (h.launcher as unknown as { d: LaunchDeps }).d;
    const base = deps.settings;
    deps.settings = () => ({ ...base(), live });
    const first = await h.launcher.launch(tweet({ authorHandle: "tesla" }), tesla);
    expect(first.dryRun).toBe(true);
    expect(first.image.mode).toBe("cached");
    live = true;
    // With live granted the launcher would broadcast; the harness has no wallet client, so the send must be what fails.
    await expect(h.launcher.launch(tweet({ authorHandle: "tesla", id: "2" }), tesla)).rejects.toThrow();
  });

  it("applies cached as an override to a generate rule, with the animal shortcut", async () => {
    const h = harness({ check: { isAnimal: true, animal: "cat", isMeme: false }, settings: { imageSource: "cached" } });
    const t = tweet({ authorHandle: "elonmusk", id: "8", mediaUrls: ["https://pbs.twimg.com/media/cat.jpg"] });
    const r = await h.launcher.launch(t, elon);
    expect(r.image.mode).toBe("cached");
    expect(r.image.source).toBe("tweet");
    expect(h.calls).toContain("inspect:tweet.jpg");
  });
});
