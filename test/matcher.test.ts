import { describe, expect, it } from "vitest";
import { matchTweet } from "../src/rules/matcher.js";
import { resolveRules } from "../src/config/rules.js";
import type { Pair } from "../src/config/pairs.js";
import type { TweetEvent } from "../src/feed/types.js";

const pairs: Pair[] = [
  { symbol: "TSLA", name: "Tesla", kind: "stock", address: "0x322F0929c4625eD5bAd873c95208D54E1c003b2d", decimals: 18 },
  {
    symbol: "NVDA",
    name: "NVIDIA",
    kind: "stock",
    address: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC",
    decimals: 18,
  },
  {
    symbol: "BABA",
    name: "Alibaba",
    kind: "stock",
    address: "0xad25Ac6C84D497db898fa1E8387bf6Af3532a1c4",
    decimals: 18,
    available: false,
  },
];

const cfg = resolveRules(
  {
    rules: [
      { type: "account", handle: "@ElonMusk", pair: "tsla" },
      { type: "keyword", pattern: "\\bnvidia\\b", handles: ["jensenhuang"], pair: "NVDA", includeReplies: true },
      { type: "keyword", pattern: "gpu", pair: "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec" },
      { type: "account", handle: "realdonaldtrump", pair: "TSLA", requireMeme: true, image: "tweet" },
      { type: "account", handle: "photos", pair: "TSLA", image: "tweet" },
    ],
  },
  pairs,
);

function tweet(over: Partial<TweetEvent>): TweetEvent {
  const now = new Date();
  return {
    id: "1",
    url: "https://x.com/a/status/1",
    authorHandle: "someone",
    authorName: "Someone",
    text: "hello",
    mediaUrls: [],
    kind: "original",
    createdAt: now,
    receivedAt: now,
    raw: null,
    ...over,
  };
}

describe("resolveRules", () => {
  it("normalizes handles and resolves pairs by symbol or address", () => {
    expect(cfg.rules[0]?.handle).toBe("elonmusk");
    expect(cfg.rules[0]?.pair.symbol).toBe("TSLA");
    expect(cfg.rules[2]?.pair.symbol).toBe("NVDA");
    expect(cfg.rules[0]?.cooldownMinutes).toBe(10);
    expect(cfg.rules[0]?.keyword).toBe("Tesla");
  });
  it("defaults to cached images and derives requireImage from requireMeme and image: tweet", () => {
    expect(cfg.rules[0]).toMatchObject({ image: "cached", requireImage: false, requireMeme: false });
    expect(cfg.rules[3]).toMatchObject({ image: "tweet", requireImage: true, requireMeme: true });
    expect(cfg.rules[4]).toMatchObject({ image: "tweet", requireImage: true, requireMeme: false });
    expect(() =>
      resolveRules({ rules: [{ type: "account", handle: "x", pair: "TSLA", image: "nope" }] }, pairs),
    ).toThrow();
  });
  it("rejects unknown and unavailable pairs", () => {
    expect(() => resolveRules({ rules: [{ type: "account", handle: "x", pair: "NOPE" }] }, pairs)).toThrow(
      /unknown pair/,
    );
    expect(() => resolveRules({ rules: [{ type: "account", handle: "x", pair: "BABA" }] }, pairs)).toThrow(
      /unavailable/,
    );
  });
});

describe("matchTweet", () => {
  it("matches account rules case-insensitively", () => {
    const m = matchTweet(tweet({ authorHandle: "ElonMusk" }), cfg.rules);
    expect(m?.rule.pair.symbol).toBe("TSLA");
  });
  it("skips replies and retweets unless the rule opts in", () => {
    expect(matchTweet(tweet({ authorHandle: "elonmusk", kind: "retweet" }), cfg.rules)).toBeUndefined();
    expect(
      matchTweet(tweet({ authorHandle: "jensenhuang", kind: "reply", text: "NVIDIA wins" }), cfg.rules)?.rule.pair
        .symbol,
    ).toBe("NVDA");
  });
  it("holds image-gated rules back until the tweet carries an image", () => {
    expect(matchTweet(tweet({ authorHandle: "realdonaldtrump", text: "BIG NEWS" }), cfg.rules)).toBeUndefined();
    expect(
      matchTweet(
        tweet({ authorHandle: "realdonaldtrump", mediaUrls: ["https://pbs.twimg.com/media/m.jpg"] }),
        cfg.rules,
      )?.rule.id,
    ).toBe("account:realdonaldtrump:TSLA");
    expect(matchTweet(tweet({ authorHandle: "photos" }), cfg.rules)).toBeUndefined();
    expect(matchTweet(tweet({ authorHandle: "photos", mediaUrls: ["https://x/a.png"] }), cfg.rules)?.rule.id).toBe(
      "account:photos:TSLA",
    );
  });
  it("restricts keyword rules to listed handles", () => {
    expect(matchTweet(tweet({ authorHandle: "random", text: "nvidia rocks" }), cfg.rules)).toBeUndefined();
    expect(matchTweet(tweet({ authorHandle: "random", text: "new GPU drop" }), cfg.rules)?.matchedText).toBe("GPU");
  });
});
