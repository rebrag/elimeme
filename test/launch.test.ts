import pino from "pino";
import { describe, expect, it } from "vitest";
import {
  failedPair,
  Launcher,
  LaunchFailed,
  LaunchRefused,
  LaunchSkipped,
  pairingFor,
  refusalRecord,
  type LaunchDeps,
  type LaunchSettings,
} from "../src/long/launch.js";
import {
  LAUNCH_SCORE_MIN,
  NO_IMAGE,
  type CoinIdea,
  type CoinNamer,
  type ImageCheck,
  type Pairing,
} from "../src/brain/claude.js";
import type { ImageBytes, ImageService } from "../src/brain/images.js";
import type { ReuseMatch } from "../src/brain/reuse.js";
import { resolveRules } from "../src/config/rules.js";
import type { Pair } from "../src/config/pairs.js";
import type { ParentTweet, TweetEvent } from "../src/feed/types.js";
import type { Clients } from "../src/long/chain.js";
import type { LongApi, PreparedLaunch } from "../src/long/api.js";
import type { PrivySession } from "../src/long/privy.js";

const pairs: Pair[] = [
  { symbol: "TSLA", name: "Tesla", kind: "stock", address: "0x322F0929c4625eD5bAd873c95208D54E1c003b2d", decimals: 18 },
  {
    symbol: "AI",
    name: "ArtificialINU",
    kind: "token",
    address: "0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18",
    decimals: 18,
  },
  {
    symbol: "USDG",
    name: "Global Dollar",
    kind: "stable",
    address: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    decimals: 6,
  },
];
const [tsla, ai] = pairs as [Pair, Pair, Pair];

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
      { type: "account", handle: "vitalikbuterin", pair: "auto", includeReplies: true },
    ],
    defaults: { fallbackPair: "AI" },
  },
  pairs,
);
const [trump, elon, tesla, nvidia, vitalik] = cfg.rules as [
  (typeof cfg.rules)[number],
  (typeof cfg.rules)[number],
  (typeof cfg.rules)[number],
  (typeof cfg.rules)[number],
  (typeof cfg.rules)[number],
];

const idea: CoinIdea = {
  hook: "the rocket is out of this world",
  launch: true,
  score: 8,
  name: "Out Of This World",
  ticker: "OOTW",
  alternates: ["WORLD", "OUTW", "OTW"],
  joke: "Tesla cars are out of this world, and so is the rocket",
  keyword: "rocket",
  imagePrompt: "A cartoon rocket wearing sunglasses",
};

/** The judge's best candidate when nothing lands: kept for review, never launched. */
const dull: CoinIdea = {
  hook: "none",
  launch: false,
  score: 3,
  name: "Quarterly Update",
  ticker: "UPDATE",
  alternates: [],
  joke: "The tweet is an earnings note and the best pun only works if you read it",
  keyword: "spreadsheet",
  imagePrompt: "A bored cat asleep on a spreadsheet",
};

/** What the gmgn search names on a reuse rule. */
const match: ReuseMatch = {
  chain: "sol",
  address: "So1anaAddr",
  name: "Quarterly Update",
  symbol: "UPDATE",
  logoUrl: "https://gmgn.ai/external-res/update_v2.webp",
  tier: "name",
  athMarketCap: 250_000,
  holders: 1200,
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

function bytes(source: ImageBytes["source"], filename = `${source}.png`): ImageBytes {
  return { bytes: new Uint8Array([1]), mime: "image/png", filename, source };
}

interface Harness {
  launcher: Launcher;
  calls: string[];
  namedTweets: TweetEvent[];
  pairings: Pairing[];
}

function harness(opts: {
  check?: ImageCheck;
  cached?: boolean;
  generateFails?: boolean;
  remixFails?: boolean;
  parent?: ParentTweet;
  canGenerate?: boolean;
  reuseMiss?: boolean;
  settings?: Partial<LaunchSettings>;
  /** What the judge answers; the launchable `idea` unless a test wants a refusal. */
  idea?: CoinIdea;
  /** What the namer writes for the pair on an auto rule; "none" unless a test picks one. */
  pick?: string;
  /** Makes the ticker check blow up, for failures after the pair is settled. */
  factoryFails?: boolean;
}): Harness {
  const calls: string[] = [];
  const namedTweets: TweetEvent[] = [];
  const pairings: Pairing[] = [];
  const brain: CoinNamer = {
    coinIdea: (t, pairing) => {
      calls.push("coinIdea");
      namedTweets.push(t);
      pairings.push(pairing);
      const named = opts.idea ?? idea;
      if (pairing.mode === "fixed")
        return Promise.resolve({ idea: named, pair: pairing.pair, pairSource: "rule", pick: null });
      // The fake namer resolves its pick the way the real one does: offered symbol or the fallback.
      const pick = opts.pick ?? "none";
      const chosen = pairing.choices.find((p) => p.symbol === pick.toUpperCase());
      return Promise.resolve(
        chosen
          ? { idea: named, pair: chosen, pairSource: "chosen", pick }
          : { idea: named, pair: pairing.fallback, pairSource: "fallback", pick },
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
      prepareLaunch: () => Promise.resolve(prepared),
      isAssetIndexed: () => Promise.resolve(true),
    } as unknown as LongApi,
    privy: { getAccessToken: () => Promise.resolve("token") } as unknown as PrivySession,
    factory: {
      availability: (t: string[]) =>
        opts.factoryFails ? Promise.reject(new Error("rpc down")) : Promise.resolve(new Map(t.map((x) => [x, true]))),
    },
    brain,
    images,
    reuse: {
      findLogo: (i: CoinIdea, tweetId: string) => {
        calls.push(`reuse:${tweetId}:${i.name}`);
        return Promise.resolve(opts.reuseMiss ? undefined : bytes("reused", "1.webp"));
      },
      findMatch: (i: CoinIdea, tweetId: string) => {
        calls.push(`match:${tweetId}:${i.name}`);
        return Promise.resolve(opts.reuseMiss ? undefined : match);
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
  return { launcher: new Launcher(deps), calls, namedTweets, pairings };
}

describe("Launcher pair choice", () => {
  it("tells the namer the rule's pair, and launches against it", async () => {
    const h = harness({});
    const r = await h.launcher.launch(tweet({}), tesla);
    expect(h.pairings).toEqual([{ mode: "fixed", pair: tsla }]);
    expect(r.pair).toBe(tsla);
    expect(r.pairSource).toBe("rule");
    expect(r.numeraire).toBe(tsla.address);
  });

  it("offers an auto rule every choosable pair and launches against the namer's pick", async () => {
    const h = harness({ pick: "tsla" });
    const t = tweet({ authorHandle: "vitalikbuterin" });
    const r = await h.launcher.launch(t, vitalik);
    // Stablecoins are never offered; the fallback rides along separately.
    expect(h.pairings).toEqual([{ mode: "auto", choices: [tsla, ai], fallback: ai }]);
    expect(r.pair).toBe(tsla);
    expect(r.pairSource).toBe("chosen");
    expect(r.pairSymbol).toBe("TSLA");
    expect(r.numeraire).toBe(tsla.address);
    // No keyword hint on an auto rule: it would pull the pick toward one company.
    expect(vitalik.keyword).toBeUndefined();
  });

  it("falls back when the namer finds no company in the post, and says so on a refusal", async () => {
    const t = tweet({ authorHandle: "vitalikbuterin" });
    const r = await harness({}).launcher.launch(t, vitalik);
    expect(r.pair).toBe(ai);
    expect(r.pairSource).toBe("fallback");

    const refused = (await harness({ idea: dull })
      .launcher.launch(t, vitalik)
      .catch((e: unknown) => e)) as LaunchRefused;
    expect(refused).toBeInstanceOf(LaunchRefused);
    expect(refused.pair).toBe(ai);
    const ctx = { tweet: t, rule: vitalik, model: "m", dryRun: true, startedAt: new Date(0), finishedAt: new Date(1) };
    expect(refusalRecord(refused, ctx).pairSymbol).toBe("AI");
    const picked = (await harness({ idea: dull, pick: "TSLA" })
      .launcher.launch(t, vitalik)
      .catch((e: unknown) => e)) as LaunchRefused;
    expect(refusalRecord(picked, ctx).pairSymbol).toBe("TSLA");
  });

  it("labels a failure after naming with the settled pair, and one before it with the rule's", async () => {
    const t = tweet({ authorHandle: "vitalikbuterin" });
    const late = await harness({ pick: "TSLA", factoryFails: true })
      .launcher.launch(t, vitalik)
      .catch((e: unknown) => e);
    expect(late).toBeInstanceOf(LaunchFailed);
    expect((late as LaunchFailed).message).toBe("rpc down");
    expect((late as LaunchFailed).cause).toBeInstanceOf(Error);
    expect(failedPair(late, vitalik)).toBe(tsla);

    // A skip is not a failure and is never wrapped.
    const skipped = await harness({ idea: dull })
      .launcher.launch(t, vitalik)
      .catch((e: unknown) => e);
    expect(skipped).toBeInstanceOf(LaunchSkipped);
    expect(failedPair(new Error("before naming"), vitalik)).toBe(ai);
    expect(failedPair(new Error("before naming"), tesla)).toBe(tsla);
  });

  it("describes the pairing for a rule", () => {
    expect(pairingFor(tesla)).toEqual({ mode: "fixed", pair: tsla });
    expect(pairingFor(vitalik)).toEqual({ mode: "auto", choices: [tsla, ai], fallback: ai });
  });
});

describe("Launcher funny judgement", () => {
  it("refuses an idea below the bar before any picture, ticker check or upload, and keeps the idea", async () => {
    const h = harness({ idea: dull });
    const t = tweet({ authorHandle: "elonmusk", id: "5" });
    const err = await h.launcher.launch(t, elon).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LaunchRefused);
    expect(err).toBeInstanceOf(LaunchSkipped);
    const refused = err as LaunchRefused;
    expect(refused.idea).toBe(dull);
    expect(refused.threshold).toBe(LAUNCH_SCORE_MIN);
    expect(refused.reason).toBe("not funny enough: Quarterly Update ($UPDATE) scored 3/10, needs 7");
    // The naming call is the only thing that ran: no remix, no fresh picture, no cache lookup, no gmgn search.
    expect(h.calls).toEqual(["coinIdea"]);
    expect(refused.reuse).toBeUndefined();
    const record = refusalRecord(refused, {
      tweet: t,
      rule: elon,
      model: "claude-sonnet-5",
      dryRun: true,
      startedAt: new Date("2026-09-20T10:00:00.000Z"),
      finishedAt: new Date("2026-09-20T10:00:02.500Z"),
    });
    expect(record).toMatchObject({
      tweetId: "5",
      handle: "elonmusk",
      ruleId: elon.id,
      pairSymbol: "TSLA",
      ticker: "UPDATE",
      name: "Quarterly Update",
      verdict: { score: 3, threshold: 7, joke: dull.joke, hook: "none" },
      model: "claude-sonnet-5",
      dryRun: true,
      elapsedMs: 2500,
    });
    expect("reuse" in record).toBe(false);
  });

  it("names the gmgn logo a refused idea on a reuse rule would have copied, without downloading it", async () => {
    const h = harness({ idea: dull });
    const t = tweet({ authorHandle: "nvidia", id: "6" });
    const err = await h.launcher.launch(t, nvidia).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LaunchRefused);
    const refused = err as LaunchRefused;
    expect(refused.reuse).toBe(match);
    // A search, not a download: findLogo (which keeps a copy on disk) is never called.
    expect(h.calls).toEqual(["coinIdea", "match:6:Quarterly Update"]);
    const ctx = { tweet: t, rule: nvidia, model: "m", dryRun: true, startedAt: new Date(0), finishedAt: new Date(1) };
    expect(refusalRecord(refused, ctx).reuse).toEqual(match);

    const miss = harness({ idea: dull, reuseMiss: true });
    const none = (await miss.launcher.launch(t, nvidia).catch((e: unknown) => e)) as LaunchRefused;
    expect(none.reuse).toBeNull();
    expect(refusalRecord(none, ctx).reuse).toBeNull();

    // The global override sends every rule to gmgn, so a generate rule's refusal names a logo too.
    const overridden = harness({ idea: dull, settings: { imageSource: "reuse" } });
    const via = (await overridden.launcher.launch(t, elon).catch((e: unknown) => e)) as LaunchRefused;
    expect(via.reuse).toBe(match);
  });

  it("lets the score alone decide: short of the bar refuses, on the bar launches whatever the launch flag says", async () => {
    await expect(
      harness({ idea: { ...idea, launch: true, score: 6 } }).launcher.launch(tweet({}), tesla),
    ).rejects.toBeInstanceOf(LaunchRefused);
    const flagged = await harness({ idea: { ...idea, launch: false, score: 9 } }).launcher.launch(tweet({}), tesla);
    expect(flagged.idea.score).toBe(9);
    const r = await harness({ idea: { ...idea, score: 7 } }).launcher.launch(tweet({}), tesla);
    expect(r.idea.score).toBe(7);
  });

  it("honours a rule's own bar: minScore lowers it, and 0 launches a dull idea with its score on the record", async () => {
    const lenient = resolveRules(
      {
        rules: [
          { type: "account", handle: "nate", pair: "TSLA", keyword: "orb", minScore: 0 },
          { type: "account", handle: "lower", pair: "TSLA", keyword: "orb", minScore: 5 },
        ],
      },
      pairs,
    ).rules as [(typeof cfg.rules)[number], (typeof cfg.rules)[number]];
    expect(tesla.minScore).toBe(LAUNCH_SCORE_MIN);
    const launched = await harness({ idea: dull }).launcher.launch(tweet({ authorHandle: "nate" }), lenient[0]);
    expect(launched.idea).toBe(dull);
    const six = { ...idea, launch: false, score: 6 };
    const lowered = await harness({ idea: six }).launcher.launch(tweet({ authorHandle: "lower" }), lenient[1]);
    expect(lowered.idea.score).toBe(6);
    const err = await harness({ idea: { ...idea, score: 4 } })
      .launcher.launch(tweet({ authorHandle: "lower" }), lenient[1])
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LaunchRefused);
    expect((err as LaunchRefused).threshold).toBe(5);
    expect((err as LaunchRefused).reason).toMatch(/needs 5$/);
  });

  it("still runs the meme gate first, so a non-meme is skipped without paying for the judge", async () => {
    const h = harness({ idea: dull, check: { isAnimal: false, animal: null, isMeme: false } });
    const t = tweet({ authorHandle: "realdonaldtrump", mediaUrls: ["https://pbs.twimg.com/media/podium.jpg"] });
    const err = await h.launcher.launch(t, trump).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LaunchSkipped);
    expect(err).not.toBeInstanceOf(LaunchRefused);
    expect(h.calls).not.toContain("coinIdea");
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
    expect(r.imageSource).toBe("tweet");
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
    expect(r.imageSource).toBe("remixed");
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
    expect(r.imageSource).toBe("generated");
    expect(h.calls).toEqual(["coinIdea", "fresh:42:A cartoon rocket wearing sunglasses"]);
  });

  it("falls back from a failed remix to a fresh scene, then to the cached keyword picture", async () => {
    const h = harness({ remixFails: true, generateFails: true });
    const t = tweet({ authorHandle: "elonmusk", id: "9", mediaUrls: ["https://pbs.twimg.com/media/face.jpg"] });
    const r = await h.launcher.launch(t, elon);
    expect(r.imageSource).toBe("cached");
    expect(h.calls.filter((c) => c.startsWith("generate:"))).toEqual([]);
    expect(h.calls.slice(-1)).toEqual(["cached:cybertruck"]);
  });

  it("keeps the animal-photo shortcut and cached picture for default rules", async () => {
    const animal = harness({ check: { isAnimal: true, animal: "dog", isMeme: false } });
    const withDog = tweet({ mediaUrls: ["https://pbs.twimg.com/media/dog.jpg"] });
    expect((await animal.launcher.launch(withDog, tesla)).imageSource).toBe("tweet");

    const plain = harness({});
    const r = await plain.launcher.launch(tweet({}), tesla);
    expect(r.imageSource).toBe("cached");
    expect(plain.calls).toEqual(["coinIdea", "cached:cybertruck"]);
  });

  it("copies an existing gmgn logo on a reuse rule", async () => {
    const h = harness({});
    const r = await h.launcher.launch(tweet({ authorHandle: "nvidia" }), nvidia);
    expect(r.imageSource).toBe("reused");
    expect(h.calls).toEqual(["coinIdea", "reuse:1:Out Of This World"]);
  });

  it("falls back to the cached keyword picture when nothing on gmgn matches", async () => {
    const h = harness({ reuseMiss: true });
    const r = await h.launcher.launch(tweet({ authorHandle: "nvidia" }), nvidia);
    expect(r.imageSource).toBe("cached");
    expect(h.calls).toEqual(["coinIdea", "reuse:1:Out Of This World", "cached:gpu"]);
  });

  it("never spends a vision call or takes the animal shortcut on a reuse rule", async () => {
    const h = harness({ check: { isAnimal: true, animal: "dog", isMeme: false } });
    const t = tweet({ authorHandle: "nvidia", mediaUrls: ["https://pbs.twimg.com/media/dog.jpg"] });
    const r = await h.launcher.launch(t, nvidia);
    expect(r.imageSource).toBe("reused");
    expect(r.imageMode).toBe("reuse");
    expect(h.calls).toEqual(["download:https://pbs.twimg.com/media/dog.jpg", "coinIdea", "reuse:1:Out Of This World"]);
  });
});

describe("Launcher global image override", () => {
  it("sends every rule to the gmgn search when the override is reuse, even a generate rule with a picture", async () => {
    const h = harness({ settings: { imageSource: "reuse" } });
    const t = tweet({ authorHandle: "elonmusk", id: "5", mediaUrls: ["https://pbs.twimg.com/media/face.jpg"] });
    const r = await h.launcher.launch(t, elon);
    expect(r.imageMode).toBe("reuse");
    expect(r.imageSource).toBe("reused");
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
    expect(r.imageSource).toBe("cached");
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
    expect(first.imageMode).toBe("cached");
    live = true;
    // With live granted the launcher would broadcast; the harness has no wallet client, so the send must be what fails.
    await expect(h.launcher.launch(tweet({ authorHandle: "tesla", id: "2" }), tesla)).rejects.toThrow();
  });

  it("applies cached as an override to a generate rule, with the animal shortcut", async () => {
    const h = harness({ check: { isAnimal: true, animal: "cat", isMeme: false }, settings: { imageSource: "cached" } });
    const t = tweet({ authorHandle: "elonmusk", id: "8", mediaUrls: ["https://pbs.twimg.com/media/cat.jpg"] });
    const r = await h.launcher.launch(t, elon);
    expect(r.imageMode).toBe("cached");
    expect(r.imageSource).toBe("tweet");
    expect(h.calls).toContain("inspect:tweet.jpg");
  });
});
