import pino from "pino";
import { describe, expect, it } from "vitest";
import {
  LaunchFailed,
  Launcher,
  LaunchSkipped,
  failedPair,
  type LaunchDeps,
  type LaunchSettings,
} from "../src/long/launch.js";
import {
  NO_IMAGE,
  type CoinIdea,
  type CoinNamer,
  type ImageCheck,
  type NamerVersions,
  type Pairing,
} from "../src/brain/claude.js";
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
  {
    symbol: "OPENAIx1L",
    name: "OpenAI",
    kind: "token",
    address: "0x1111111111111111111111111111111111111111",
    decimals: 18,
  },
  {
    symbol: "USDG",
    name: "Global Dollar",
    kind: "stable",
    address: "0x2222222222222222222222222222222222222222",
    decimals: 6,
  },
];
const tsla = pairs[0]!;
const openai = pairs[1]!;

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
  candidates: [
    { ticker: "OOTW", name: "Out Of This World", imagePrompt: "A cartoon rocket wearing sunglasses" },
    { ticker: "WORLD", name: "World Tour", imagePrompt: "A globe on a rocket" },
    { ticker: "OUTW", name: "Outward Bound", imagePrompt: "A rocket leaving orbit" },
    { ticker: "OTW", name: "On The Way", imagePrompt: "A rocket on a road" },
  ],
  keyword: "rocket",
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

const REUSE_QUERIES = ["ootw", "outofthisworld", "world", "worldtour"];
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
  /** What each naming call was told about the pair, and which versions it ran with. */
  pairings: Pairing[];
  versions: NamerVersions[];
  hints: (string | undefined)[];
  /** The free ticker list each reuse search was given. */
  freeSeen: string[][];
  /** The ticker of each launch prepared with long.xyz. */
  preparedTickers: string[];
  /** The numeraire of each launch prepared with long.xyz. */
  preparedNumeraires: string[];
}

function harness(opts: {
  check?: ImageCheck;
  cached?: boolean;
  generateFails?: boolean;
  remixFails?: boolean;
  parent?: ParentTweet;
  canGenerate?: boolean;
  reuseMiss?: boolean;
  /** The reuse hit is a same-name coin on the WORLD candidate. */
  reuseSameName?: boolean;
  /** Tickers the chain reports taken. */
  taken?: string[];
  /** What the fake namer writes for the pair under the namer pair source. */
  pick?: string;
  /** The naming call fails. */
  namingFails?: boolean;
  settings?: Partial<LaunchSettings>;
}): Harness {
  const calls: string[] = [];
  const namedTweets: TweetEvent[] = [];
  const pairings: Pairing[] = [];
  const versions: NamerVersions[] = [];
  const hints: (string | undefined)[] = [];
  const freeSeen: string[][] = [];
  const preparedTickers: string[] = [];
  const preparedNumeraires: string[] = [];
  const brain: CoinNamer = {
    coinIdea: (t, pairing, o) => {
      calls.push("coinIdea");
      namedTweets.push(t);
      pairings.push(pairing);
      versions.push(o.versions);
      hints.push(o.hint);
      if (opts.namingFails) return Promise.reject(new Error("claude down"));
      if (pairing.mode === "fixed")
        return Promise.resolve({ idea, pair: pairing.pair, pairOutcome: "rule", pick: null });
      const pick = opts.pick ?? "none";
      const chosen = pairing.choices.find((p) => p.symbol === pick);
      return Promise.resolve(
        chosen
          ? { idea, pair: chosen, pairOutcome: "chosen", pick }
          : { idea, pair: pairing.fallback, pairOutcome: "fallback", pick },
      );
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
    generateFresh: (scene: string, pair: string, tweetId: string) => {
      calls.push(`fresh:${tweetId}:${scene}${pair === "Tesla" ? "" : `:${pair}`}`);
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
      prepareLaunch: (req: { ticker: string; numeraire: string }) => {
        preparedTickers.push(req.ticker);
        preparedNumeraires.push(req.numeraire);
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
        calls.push(`reuse:${tweetId}:${target.candidates.map((c) => c.ticker).join("/")}`);
        // The real finder never throws: a failed chain check is a miss there, and the launcher reports the failure.
        const free = await target.free.catch(() => []);
        freeSeen.push(free);
        if (opts.reuseMiss || free.length === 0) return { queries: REUSE_QUERIES, borrowed: null };
        const borrowed = opts.reuseSameName ? { ...BORROWED, name: "World Tour", tier: "name" as const } : BORROWED;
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
      pairSource: "rule",
      tickerSource: "punchline",
      nameSource: "around-ticker",
      imageSource: "rules",
      reuseMissPolicy: "fallback",
      liveImageTimeoutMs: 1000,
      generateImageTimeoutMs: 1000,
      ...opts.settings,
    }),
    pairChoices: [tsla, openai],
  };
  return {
    launcher: new Launcher(deps),
    calls,
    namedTweets,
    pairings,
    versions,
    hints,
    freeSeen,
    preparedTickers,
    preparedNumeraires,
  };
}

const ALL_CANDIDATES = [
  "OOTW",
  "WORLD",
  "OUTW",
  "OTW",
  ...["OOTW", "WORLD", "OUTW", "OTW"].flatMap((t) => ["X", "XX", "XXX", "IO", "AI", "COIN"].map((s) => t + s)),
];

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

  it("launches as the candidate a same-name coin was named after", async () => {
    const h = harness({ reuseSameName: true, taken: ["OOTW"] });
    const r = await h.launcher.launch(tweet({ authorHandle: "nvidia" }), nvidia);
    expect(r.ticker).toBe("WORLD");
    expect(r.name).toBe("World Tour");
    expect(r.image.reuse?.borrowed).toMatchObject({ name: "World Tour", tier: "name", ticker: "WORLD" });
  });

  it("takes the first free ticker on every other mode without consulting the logo", async () => {
    const h = harness({ taken: ["OOTW"] });
    const r = await h.launcher.launch(tweet({ authorHandle: "elonmusk", id: "42" }), elon);
    expect(r.ticker).toBe("WORLD");
    expect(h.freeSeen).toEqual([]);
    expect(h.calls).toEqual(["coinIdea", "fresh:42:A globe on a rocket"]);
  });

  it("fails the launch, not just the reuse search, when every ticker is taken", async () => {
    const h = harness({ taken: ALL_CANDIDATES, settings: { reuseMissPolicy: "skip" } });
    await expect(h.launcher.launch(tweet({ authorHandle: "nvidia" }), nvidia)).rejects.toThrow(/all ticker candidates/);
    expect(h.preparedTickers).toEqual([]);
  });
});

describe("Launcher candidate as a unit", () => {
  it("takes the launched candidate's name and scene when the primary ticker is taken", async () => {
    const h = harness({ taken: ["OOTW"] });
    const r = await h.launcher.launch(tweet({ authorHandle: "elonmusk", id: "42" }), elon);
    expect(r.ticker).toBe("WORLD");
    expect(r.name).toBe("World Tour");
    expect(r.chosen).toEqual(idea.candidates[1]);
    expect(h.calls).toEqual(["coinIdea", "fresh:42:A globe on a rocket"]);
  });

  it("keeps the primary's name and scene under a suffixed ticker when every word is taken", async () => {
    const h = harness({ taken: ["OOTW", "WORLD", "OUTW", "OTW"] });
    const r = await h.launcher.launch(tweet({ authorHandle: "elonmusk", id: "42" }), elon);
    expect(r.ticker).toBe("OOTWX");
    expect(r.name).toBe("Out Of This World");
    expect(h.calls).toEqual(["coinIdea", "fresh:42:A cartoon rocket wearing sunglasses"]);
  });

  it("names the coin after the candidate whose logo was borrowed", async () => {
    const h = harness({});
    const r = await h.launcher.launch(tweet({ authorHandle: "nvidia" }), nvidia);
    expect(r.name).toBe("World Tour");
    expect(r.chosen.ticker).toBe("WORLD");
  });

  it("passes the settings' versions to the namer and records them on the result", async () => {
    const h = harness({ settings: { tickerSource: "company", nameSource: "spelled-joke" } });
    const r = await h.launcher.launch(tweet({}), tesla);
    expect(h.versions).toEqual([{ ticker: "company", name: "spelled-joke" }]);
    expect(h.hints).toEqual(["cybertruck"]);
    expect(r.decisions).toEqual({
      pair: "rule",
      ticker: "company",
      name: "spelled-joke",
      image: "rules",
      pairOutcome: "rule",
    });
    expect(r.pair).toBe(tsla);
    expect(r.pairOutcome).toBe("rule");
  });
});

describe("Launcher pair source", () => {
  it("fixes the rule's pair by default", async () => {
    const h = harness({});
    await h.launcher.launch(tweet({}), tesla);
    expect(h.pairings).toEqual([{ mode: "fixed", pair: tsla }]);
    expect(h.preparedNumeraires).toEqual([tsla.address]);
  });

  it("lets Claude pick the pair, launches against it, and draws with a nod to it", async () => {
    const h = harness({ pick: "OPENAIx1L", settings: { pairSource: "namer" } });
    const r = await h.launcher.launch(tweet({ authorHandle: "elonmusk", id: "42" }), elon);
    expect(h.pairings).toEqual([{ mode: "namer", choices: [tsla, openai], fallback: tsla }]);
    expect(h.hints).toEqual([undefined]);
    expect(r.pair).toBe(openai);
    expect(r.pairSymbol).toBe("OPENAIx1L");
    expect(r.pairOutcome).toBe("chosen");
    expect(h.preparedNumeraires).toEqual([openai.address]);
    expect(h.calls).toEqual(["coinIdea", "fresh:42:A cartoon rocket wearing sunglasses:OpenAI"]);
    expect(r.decisions.pairOutcome).toBe("chosen");
  });

  it("skips the rule's keyword picture on a chosen pair and uses the idea's own keyword", async () => {
    const h = harness({ pick: "OPENAIx1L", settings: { pairSource: "namer" } });
    const r = await h.launcher.launch(tweet({}), tesla);
    expect(r.pair).toBe(openai);
    expect(h.calls).toEqual(["coinIdea", "cached:rocket"]);
  });

  it("falls back to the rule's pair when Claude picks none, keeping the rule's keyword picture", async () => {
    const h = harness({ pick: "none", settings: { pairSource: "namer" } });
    const r = await h.launcher.launch(tweet({}), tesla);
    expect(r.pair).toBe(tsla);
    expect(r.pairOutcome).toBe("fallback");
    expect(h.calls).toEqual(["coinIdea", "cached:cybertruck"]);
  });

  it("labels a failure after naming with the settled pair, and one before it with the rule's", async () => {
    const h = harness({ pick: "OPENAIx1L", taken: ALL_CANDIDATES, settings: { pairSource: "namer" } });
    const err = await h.launcher.launch(tweet({}), tesla).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LaunchFailed);
    expect((err as LaunchFailed).pair).toBe(openai);
    expect((err as Error).message).toMatch(/all ticker candidates/);
    expect(failedPair(err, tesla)).toBe(openai);

    const early = harness({ namingFails: true, settings: { pairSource: "namer" } });
    const before = await early.launcher.launch(tweet({}), tesla).catch((e: unknown) => e);
    expect(before).not.toBeInstanceOf(LaunchFailed);
    expect(failedPair(before, tesla)).toBe(tsla);

    const skipped = harness({ reuseMiss: true, settings: { imageSource: "reuse", reuseMissPolicy: "skip" } });
    await expect(skipped.launcher.launch(tweet({}), tesla)).rejects.toBeInstanceOf(LaunchSkipped);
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
    expect(r.name).toBe("Out Of This World");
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
    expect(h.calls).toEqual(["coinIdea", "reuse:1:OOTW/WORLD/OUTW/OTW"]);
  });

  it("falls back to the cached keyword picture when nothing on gmgn matches, keeping the words it tried", async () => {
    const h = harness({ reuseMiss: true });
    const r = await h.launcher.launch(tweet({ authorHandle: "nvidia" }), nvidia);
    expect(r.image).toEqual({ mode: "reuse", source: "cached", reuse: { queries: REUSE_QUERIES, borrowed: null } });
    expect(h.calls).toEqual(["coinIdea", "reuse:1:OOTW/WORLD/OUTW/OTW", "cached:gpu"]);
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
    expect(h.calls).toEqual([
      "download:https://pbs.twimg.com/media/dog.jpg",
      "coinIdea",
      "reuse:1:OOTW/WORLD/OUTW/OTW",
    ]);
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
    expect(h.calls).toEqual([
      "download:https://pbs.twimg.com/media/face.jpg",
      "coinIdea",
      "reuse:5:OOTW/WORLD/OUTW/OTW",
    ]);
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
    expect(h.calls).toEqual(["coinIdea", "reuse:1:OOTW/WORLD/OUTW/OTW", "cached:cybertruck"]);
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
