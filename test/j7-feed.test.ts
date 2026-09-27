import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeTweet } from "../src/feed/normalize.js";
import { matchTweet } from "../src/rules/matcher.js";
import { resolveRules } from "../src/config/rules.js";
import type { Pair } from "../src/config/pairs.js";

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/j7-tweets.json", import.meta.url), "utf8")) as unknown[];
const received = new Date("2026-09-12T20:15:00Z");
const pairs: Pair[] = [
  {
    symbol: "SPCX",
    name: "SpaceX",
    kind: "stock",
    address: "0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa",
    decimals: 18,
  },
];

describe("j7tracker payloads", () => {
  it("normalizes a plain tweet with media", () => {
    const t = normalizeTweet(fixtures[0], received);
    expect(t).toMatchObject({
      id: "2098867685312671894",
      authorHandle: "himgajria",
      avatarUrl: "https://pbs.twimg.com/profile_images/2093715647473872896/7edfAcQp_400x400.jpg",
      authorName: "Him",
      kind: "original",
      url: "https://x.com/himgajria/status/2098867685312671894",
      mediaUrls: ["https://pbs.twimg.com/media/example1.jpg"],
      verified: true,
      label: "Crypto trader / KOL",
    });
    expect(t?.createdAt.toISOString()).toBe(new Date(1789244025911).toISOString());
    expect(t?.text).toContain("mindshare");
  });

  it("flags replies, retweets (with original media), and external items", () => {
    const reply = normalizeTweet(fixtures[1], received);
    expect(reply?.kind).toBe("reply");
    expect(reply?.parent).toEqual({
      id: "2098858181510259151",
      url: "https://x.com/tyleralterman/status/2098858181510259151",
      authorHandle: "tyleralterman",
      authorName: "Tyler",
      avatarUrl: undefined,
      verified: undefined,
      text: "",
      mediaUrls: [],
    });
    expect(normalizeTweet(fixtures[0], received)?.parent).toBeUndefined();
    const rt = normalizeTweet(fixtures[3], received);
    expect(rt?.kind).toBe("retweet");
    expect(rt?.authorHandle).toBe("spacex");
    expect(rt?.mediaUrls).toEqual(["https://pbs.twimg.com/media/orig.png"]);
    const ext = normalizeTweet(fixtures[2], received);
    expect(ext?.kind).toBe("external");
    expect(ext?.createdAt.toISOString()).toBe("2026-09-12T20:11:00.000Z");
  });

  it("never matches external items or retweets by default, even for a watched handle", () => {
    const cfg = resolveRules(
      {
        rules: [
          { type: "account", handle: "complex", pair: "SPCX" },
          { type: "account", handle: "spacex", pair: "SPCX" },
        ],
      },
      pairs,
    );
    const ext = normalizeTweet(fixtures[2], received);
    const rt = normalizeTweet(fixtures[3], received);
    expect(ext && matchTweet(ext, cfg.rules)).toBeUndefined();
    expect(rt && matchTweet(rt, cfg.rules)).toBeUndefined();
    const original = normalizeTweet({ ...(fixtures[3] as object), isRetweet: false }, received);
    expect(original && matchTweet(original, cfg.rules)?.rule.pair.symbol).toBe("SPCX");
  });
});
