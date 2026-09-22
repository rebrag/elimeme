import { describe, expect, it } from "vitest";
import { countWords, matchTweet } from "../src/rules/matcher.js";
import { resolveRules } from "../src/config/rules.js";
import { pairChoices, type Pair } from "../src/config/pairs.js";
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

const cfg = resolveRules(
  {
    rules: [
      { type: "account", handle: "@ElonMusk", pair: "tsla" },
      { type: "keyword", pattern: "\\bnvidia\\b", handles: ["jensenhuang"], pair: "NVDA", includeReplies: true },
      { type: "keyword", pattern: "gpu", pair: "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec" },
      { type: "account", handle: "realdonaldtrump", pair: "TSLA", requireMeme: true, image: "tweet" },
      { type: "account", handle: "photos", pair: "TSLA", image: "tweet" },
      { type: "account", handle: "chatty", pair: "TSLA", includeReplies: true, minWords: 2 },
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
    expect(cfg.rules[0]?.minWords).toBe(0);
    expect(cfg.rules[5]?.minWords).toBe(2);
    expect(cfg.rules[0]?.minScore).toBe(7);
    expect(() =>
      resolveRules({ rules: [{ type: "account", handle: "x", pair: "TSLA", minScore: 11 }] }, pairs),
    ).toThrow();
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
    expect(cfg.rules[0]).toMatchObject({ autoPair: false, pairChoices: [] });
  });

  it("lets a rule leave the pair to the namer, with a fallback from the rule or the defaults", () => {
    const auto = resolveRules(
      {
        defaults: { fallbackPair: "ai" },
        rules: [
          { type: "account", handle: "vitalikbuterin", pair: "AUTO" },
          { type: "account", handle: "toly", pair: "auto", fallbackPair: "TSLA", keyword: "solana" },
          { type: "keyword", pattern: "gm", pair: "auto" },
        ],
      },
      pairs,
    ).rules;
    // Every available pair but the stablecoin is on offer; the fallback is the record's pair until the namer picks.
    const offered = [pairs[0], pairs[1], pairs[3]];
    expect(auto[0]).toMatchObject({ id: "account:vitalikbuterin:auto", autoPair: true, pairChoices: offered });
    expect(auto[0]?.pair.symbol).toBe("AI");
    expect(auto[0]?.keyword).toBeUndefined();
    expect(auto[1]).toMatchObject({ id: "account:toly:auto", keyword: "solana" });
    expect(auto[1]?.pair.symbol).toBe("TSLA");
    expect(auto[2]?.id).toBe("keyword:2:auto");
    expect(pairChoices(pairs)).toEqual(offered);
  });

  it("refuses an auto rule without a fallback, a bad fallback, or a fallback on a fixed pair", () => {
    expect(() => resolveRules({ rules: [{ type: "account", handle: "x", pair: "auto" }] }, pairs)).toThrow(
      /needs a fallbackPair/,
    );
    expect(() =>
      resolveRules({ rules: [{ type: "account", handle: "x", pair: "auto", fallbackPair: "BABA" }] }, pairs),
    ).toThrow(/fallbackPair BABA is marked unavailable/);
    expect(() =>
      resolveRules(
        { defaults: { fallbackPair: "NOPE" }, rules: [{ type: "account", handle: "x", pair: "auto" }] },
        pairs,
      ),
    ).toThrow(/unknown fallbackPair "NOPE"/);
    expect(() =>
      resolveRules({ rules: [{ type: "account", handle: "x", pair: "TSLA", fallbackPair: "AI" }] }, pairs),
    ).toThrow(/only applies with pair "auto"/);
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
  it("holds minWords rules back until the tweet has enough words", () => {
    const chatty = (text: string, over: Partial<TweetEvent> = {}) =>
      matchTweet(tweet({ authorHandle: "chatty", text, ...over }), cfg.rules)?.rule.id;
    expect(chatty("Yes")).toBeUndefined();
    expect(chatty("🤣")).toBeUndefined();
    expect(chatty("")).toBeUndefined();
    expect(chatty("@someone Yes", { kind: "reply" })).toBeUndefined();
    expect(chatty("Wow https://t.co/abc123")).toBeUndefined();
    expect(chatty("Yes 🤣")).toBe("account:chatty:TSLA");
    expect(chatty("@someone Exactly right", { kind: "reply" })).toBe("account:chatty:TSLA");
    expect(matchTweet(tweet({ authorHandle: "elonmusk", text: "Yes" }), cfg.rules)?.rule.id).toBe(
      "account:elonmusk:TSLA",
    );
  });
  it("restricts keyword rules to listed handles", () => {
    expect(matchTweet(tweet({ authorHandle: "random", text: "nvidia rocks" }), cfg.rules)).toBeUndefined();
    expect(matchTweet(tweet({ authorHandle: "random", text: "new GPU drop" }), cfg.rules)?.matchedText).toBe("GPU");
  });
});

describe("countWords", () => {
  it("counts whitespace-separated words, ignoring links and @mentions", () => {
    expect(countWords("")).toBe(0);
    expect(countWords("   ")).toBe(0);
    expect(countWords("🤣")).toBe(1);
    expect(countWords("Yes")).toBe(1);
    expect(countWords("Big  news\ntoday")).toBe(3);
    expect(countWords("https://t.co/abc123")).toBe(0);
    expect(countWords("@a @b 🤣")).toBe(1);
    expect(countWords("email me@example.com now")).toBe(3);
  });
});
