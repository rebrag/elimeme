import pino from "pino";
import { describe, expect, it } from "vitest";
import {
  SyndicationParentFetcher,
  parseSyndicationTweet,
  syndicationToken,
  syndicationUrl,
} from "../src/feed/parent.js";

const log = pino({ level: "silent" });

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
      createdAt: "2026-09-19T21:55:00.000Z",
      text: "Maybe I will finally become a game designer",
      mediaUrls: ["https://pbs.twimg.com/media/one.jpg"],
    });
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
