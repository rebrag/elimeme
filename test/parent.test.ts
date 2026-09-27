import { readFileSync } from "node:fs";
import pino from "pino";
import { describe, expect, it } from "vitest";
import {
  SyndicationParentFetcher,
  parseSyndicationTweet,
  syndicationToken,
  syndicationUrl,
} from "../src/feed/parent.js";

const log = pino({ level: "silent" });

/** A payload captured from the embed endpoint on 2026-09-26. */
function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
}

const sample = {
  __typename: "Tweet",
  id_str: "2098858181510259151",
  text: "Maybe I will finally become a game designer",
  created_at: "2026-09-19T21:55:00.000Z",
  user: {
    screen_name: "TylerAlterman",
    name: "Tyler",
    profile_image_url_https: "https://pbs.twimg.com/profile_images/1/tyler_normal.jpg",
  },
  photos: [{ url: "https://pbs.twimg.com/media/one.jpg", width: 1, height: 1 }],
  mediaDetails: [
    { type: "photo", media_url_https: "https://pbs.twimg.com/media/one.jpg" },
    { type: "video", media_url_https: "https://pbs.twimg.com/ext_tw_video_thumb/poster.jpg" },
  ],
};

describe("syndication lookup", () => {
  it("builds the embed url with the id-derived token", () => {
    const token = syndicationToken("2098858181510259151");
    expect(token).toMatch(/^[1-9a-z]+$/);
    expect(syndicationUrl("2098858181510259151")).toBe(
      `https://cdn.syndication.twimg.com/tweet-result?id=2098858181510259151&token=${token}`,
    );
  });

  it("parses text, author, and photos, ignoring video thumbnails", () => {
    expect(parseSyndicationTweet(sample)).toEqual({
      id: "2098858181510259151",
      url: "https://x.com/tyleralterman/status/2098858181510259151",
      authorHandle: "tyleralterman",
      authorName: "Tyler",
      avatarUrl: "https://pbs.twimg.com/profile_images/1/tyler_normal.jpg",
      verified: false,
      createdAt: "2026-09-19T21:55:00.000Z",
      text: "Maybe I will finally become a game designer",
      mediaUrls: ["https://pbs.twimg.com/media/one.jpg"],
      stats: { likes: null, replies: null, retweets: null, views: null },
      kind: "original",
      replyTo: null,
      parent: null,
    });
  });

  it("keeps the counts, the blue check and the quoted post of a quote tweet", () => {
    const quote = parseSyndicationTweet(fixture("syndication-quote.json"));
    expect(quote).toMatchObject({
      id: "2103989443711598610",
      authorHandle: "toly",
      verified: true,
      kind: "quote",
      replyTo: null,
      // The top-level post never says how often it was reposted.
      stats: { likes: 24, replies: 2, retweets: null, views: null },
    });
    expect(quote?.parent).toEqual({
      id: "2103677990769230004",
      url: "https://x.com/0xtib3rius/status/2103677990769230004",
      authorHandle: "0xtib3rius",
      authorName: "Tib3rius",
      avatarUrl: "https://pbs.twimg.com/profile_images/2056076060127592448/rK26Qg-K_normal.jpg",
      verified: true,
      createdAt: "2026-09-26T02:48:12.000Z",
      text: "Can someone explain how an LLM can be mistreated or oppressed please.",
      mediaUrls: [],
      stats: { likes: 390, replies: 84, retweets: 25, views: null },
    });
  });

  it("keeps who a reply answers and the answered post", () => {
    const reply = parseSyndicationTweet(fixture("syndication-reply.json"));
    expect(reply).toMatchObject({
      authorHandle: "benjamindekr",
      kind: "reply",
      replyTo: { handle: "thebasedcapital", id: "2103988643324887233" },
    });
    expect(reply?.parent).toMatchObject({
      id: "2103988643324887233",
      authorHandle: "thebasedcapital",
      authorName: "basedcapital",
      verified: true,
      stats: { likes: 2, replies: 1, retweets: 0, views: null },
    });
  });

  it("still calls it a reply when the answered post is gone, and a nested tombstone is no parent", () => {
    const reply = parseSyndicationTweet({
      ...sample,
      in_reply_to_screen_name: "Someone",
      in_reply_to_status_id_str: "5",
      parent: { __typename: "TweetTombstone" },
    });
    expect(reply).toMatchObject({ kind: "reply", replyTo: { handle: "someone", id: "5" }, parent: null });
  });

  it("treats tombstones and garbage as not found", () => {
    expect(parseSyndicationTweet({ __typename: "TweetTombstone" })).toBeUndefined();
    expect(parseSyndicationTweet("nope")).toBeUndefined();
  });

  it("fails open on http errors, bad json, and network failures", async () => {
    const ok = new SyndicationParentFetcher(log, () => Promise.resolve(Response.json(sample)));
    expect((await ok.fetch("2098858181510259151"))?.authorHandle).toBe("tyleralterman");

    const notFound = new SyndicationParentFetcher(log, () => Promise.resolve(new Response("<html>", { status: 404 })));
    expect(await notFound.fetch("1")).toBeUndefined();

    const broken = new SyndicationParentFetcher(log, () => Promise.resolve(new Response("not json", { status: 200 })));
    expect(await broken.fetch("1")).toBeUndefined();

    const down = new SyndicationParentFetcher(log, () => Promise.reject(new Error("ECONNRESET")));
    expect(await down.fetch("1")).toBeUndefined();
  });
});
