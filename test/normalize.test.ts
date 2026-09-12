import { describe, expect, it } from "vitest";
import { normalizeTweet } from "../src/feed/normalize.js";
import { jwtExp } from "../src/long/privy.js";

describe("normalizeTweet", () => {
  it("handles flat j7-style payloads", () => {
    const t = normalizeTweet({
      tweet_id: "1234",
      tweet_text: "Cybertruck now in pink",
      twitter_username: "elonmusk",
      tweet_author: "Elon Musk",
      tweet_kinds: ["tweet"],
      media: [{ media_url_https: "https://pbs.twimg.com/media/x.jpg" }],
    });
    expect(t?.id).toBe("1234");
    expect(t?.authorHandle).toBe("elonmusk");
    expect(t?.kind).toBe("original");
    expect(t?.mediaUrls).toEqual(["https://pbs.twimg.com/media/x.jpg"]);
    expect(t?.url).toBe("https://x.com/elonmusk/status/1234");
  });
  it("handles nested twitter-api style payloads and infers kinds", () => {
    const t = normalizeTweet({
      tweet: { id_str: "9", full_text: "RT @a: hi", user: { screen_name: "Bob", name: "Bobby" } },
    });
    expect(t?.authorHandle).toBe("bob");
    expect(t?.authorName).toBe("Bobby");
    expect(t?.kind).toBe("retweet");
    const r = normalizeTweet({ id: 10, text: "yo", username: "x", in_reply_to_status_id: "3" });
    expect(r?.kind).toBe("reply");
  });
  it("returns undefined for non-tweet events", () => {
    expect(normalizeTweet({ status: "ok" })).toBeUndefined();
    expect(normalizeTweet("ping")).toBeUndefined();
  });
});

describe("jwtExp", () => {
  it("reads exp from a JWT payload", () => {
    const payload = Buffer.from(JSON.stringify({ exp: 1700000000 })).toString("base64url");
    expect(jwtExp(`h.${payload}.s`)).toBe(1700000000);
    expect(jwtExp("garbage")).toBeUndefined();
  });
});
