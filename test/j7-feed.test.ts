import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeTweet } from "../src/feed/normalize.js";
import { matchTweet } from "../src/rules/matcher.js";
import { resolveRules } from "../src/config/rules.js";
import type { Pair } from "../src/config/pairs.js";

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/j7-tweets.json", import.meta.url), "utf8")) as unknown[];
/** Three posts off the live socket in Sept 2026: an original with a full author, a reply and a quote. */
const rich = JSON.parse(readFileSync(new URL("./fixtures/j7-rich.json", import.meta.url), "utf8")) as unknown[];
/** Posts from the other platforms, shaped as j7tracker's own client builds them, plus a captured Instagram item. */
const external = JSON.parse(readFileSync(new URL("./fixtures/j7-external.json", import.meta.url), "utf8")) as unknown[];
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
    // The reposter is the author (rules match on that account); the writer of the post rides along.
    expect(rt?.authorHandle).toBe("spacex");
    expect(rt?.originalAuthor).toEqual({
      handle: "elonmusk",
      name: "elonmusk",
      avatarUrl: undefined,
      verified: undefined,
    });
    expect(reply?.originalAuthor).toBeUndefined();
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

  it("keeps the author's followers and join date, and the parent post's counts, views included", () => {
    const post = normalizeTweet(rich[0], received);
    expect(post).toMatchObject({
      authorHandle: "nypost",
      verified: true,
      followers: 4_183_036,
      joinedAt: "2008-11-18T19:46:36.000Z",
      label: "good animal news juicers",
      mediaUrls: ["https://pbs.twimg.com/media/HTML6r2XsAAHFUy.jpg"],
    });
    const reply = normalizeTweet(rich[1], received);
    expect(reply).toMatchObject({ kind: "reply", authorHandle: "deepfates", followers: 65_272, joinedAt: undefined });
    expect(reply?.parent).toMatchObject({
      id: "2104033780038004884",
      authorHandle: "yosariantwo",
      stats: { likes: 1, replies: 1, retweets: 0, views: 17 },
    });
    const quote = normalizeTweet(rich[2], received);
    expect(quote).toMatchObject({ kind: "quote", authorHandle: "brian_armstrong", followers: 3_941_212 });
    expect(quote?.parent).toMatchObject({
      id: "2103520041174274154",
      authorHandle: "davidtsocy",
      verified: true,
      stats: { likes: 253, replies: 42, retweets: 29, views: 23_056 },
    });
    expect(quote?.parent?.text.length).toBeGreaterThan(0);
    // The older fixture says nothing about any of it.
    expect(normalizeTweet(fixtures[1], received)).toMatchObject({ followers: undefined, joinedAt: undefined });
    expect(normalizeTweet(fixtures[1], received)?.parent?.stats).toBeUndefined();
  });

  it("tells the platform of every post and keeps their links, pictures and videos", () => {
    const posts = external.map((p) => normalizeTweet(p, received));
    expect(posts.map((p) => [p?.platform, p?.kind, p?.authorHandle])).toEqual([
      ["truth", "external", "realdonaldtrump"],
      ["instagram", "external", "a16z"],
      ["tiktok", "external", "khaby.lame"],
      ["youtube", "external", "roaringkitty"],
      ["bsq", "external", "cz_binance"],
      ["instagram", "external", "complex"],
      ["other", "external", "someone"],
    ]);
    expect(posts[0]).toMatchObject({
      url: "https://truthsocial.com/@realDonaldTrump/posts/115287001234567890",
      mediaUrls: ["https://static.truthsocial.com/media/steel-thumb.jpg"],
      videoUrls: [],
      verified: true,
    });
    expect(posts[0]?.createdAt.toISOString()).toBe("2026-09-27T14:00:00.000Z");
    expect(posts[1]).toMatchObject({
      url: "https://instagram.com/p/DPq7x2Yk9aB/",
      mediaUrls: ["https://scontent.cdninstagram.com/v/fund.jpg?x=1"],
    });
    // Pictures are the cover, the poster and the thumbnail, each once; the video rides along.
    expect(posts[2]).toMatchObject({
      url: "https://www.tiktok.com/@khaby.lame/video/7300000000000000000",
      mediaUrls: ["https://p16-sign.tiktokcdn.com/cover.jpg", "https://p16-sign.tiktokcdn.com/poster.jpg"],
      videoUrls: ["https://v16m.tiktokcdn.com/video.mp4"],
    });
    expect(posts[3]).toMatchObject({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", avatarUrl: undefined });
    expect(posts[4]?.createdAt.toISOString()).toBe(new Date(1790517900000).toISOString());
    expect(posts[5]?.url).toBe("https://www.instagram.com/p/DdM0Ee4D1oT/");
    // X posts say so, and the old fixtures carry no videos.
    expect(normalizeTweet(rich[0], received)).toMatchObject({ platform: "x", videoUrls: [] });
    expect(normalizeTweet(fixtures[3], received)).toMatchObject({ platform: "x", kind: "retweet" });
  });
});
