import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeDeletion, normalizeNotice } from "../src/feed/notices.js";

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/j7-notices.json", import.meta.url), "utf8")) as Record<
  string,
  unknown
>;
const received = new Date("2026-09-27T14:05:01.000Z");

describe("j7tracker notice events", () => {
  it("turns a follow into a notice naming both accounts", () => {
    const n = normalizeNotice("following_update", fixtures["following_update"], received);
    expect(n).toEqual({
      type: "follow",
      id: "follow-evt-1",
      at: "2026-09-27T14:05:01.000Z",
      receivedAt: "2026-09-27T14:05:01.000Z",
      author: {
        handle: "elonmusk",
        name: "Elon Musk",
        avatarUrl: "https://pbs.twimg.com/profile_images/e.jpg",
        verified: true,
        followers: 220_000_000,
        bio: null,
      },
      text: "followed @sama",
      changes: [],
      target: {
        handle: "sama",
        name: "Sam Altman",
        avatarUrl: "https://pbs.twimg.com/profile_images/s.jpg",
        verified: true,
        followers: 3_000_000,
        bio: "AI is cool i guess",
      },
      before: null,
      post: null,
    });
  });

  it("reads the flat account shape too, and makes an id when the event has none", () => {
    const n = normalizeNotice("unfollowing_update", fixtures["unfollowing_update"], received);
    expect(n).toMatchObject({
      type: "unfollow",
      id: `unfollow_elonmusk_${received.getTime()}`,
      author: { handle: "elonmusk", name: "Elon Musk", avatarUrl: "https://pbs.twimg.com/profile_images/e.jpg" },
      text: "unfollowed @zuck",
      target: { handle: "zuck", name: "Mark Zuckerberg", followers: 1000, verified: false },
    });
  });

  it("lists what changed on a profile, with the account as it was before", () => {
    const n = normalizeNotice("profile_update", fixtures["profile_update"], received);
    expect(n).toMatchObject({
      type: "profile",
      text: "updated: bio, avatar",
      changes: ["bio", "avatar"],
      author: { handle: "cz_binance", name: "CZ 🔶 BNB", bio: "Building. 4.", followers: 10_000_000 },
      before: {
        handle: "cz_binance",
        name: "CZ 🔶 BNB",
        bio: "Building.",
        avatarUrl: "https://pbs.twimg.com/profile_images/cz-old.jpg",
      },
    });
    const privated = normalizeNotice("profile_update", fixtures["profile_update_privated"], received);
    expect(privated).toMatchObject({ type: "profile", text: "privated their account", changes: [] });
  });

  it("carries the pinned post along, and says when one was unpinned", () => {
    const pinned = normalizeNotice("profile_pinned_update", fixtures["profile_pinned_update"], received);
    expect(pinned).toMatchObject({
      type: "pinned",
      text: "pinned a post",
      changes: ["pinned post"],
      author: { handle: "nvidia", name: "NVIDIA" },
      post: {
        id: "2104100000000000001",
        url: "https://x.com/nvidia/status/2104100000000000001",
        text: "GTC 2026 keynote is live",
        mediaUrls: ["https://pbs.twimg.com/media/gtc.jpg"],
        authorHandle: "nvidia",
        authorName: "NVIDIA",
      },
    });
    const unpinned = normalizeNotice("profile_unpinned_update", fixtures["profile_unpinned_update"], received);
    expect(unpinned).toMatchObject({ type: "pinned", text: "unpinned a post", changes: ["unpinned post"], post: null });
  });

  it("drops what names no account or is not a notice event", () => {
    expect(normalizeNotice("following_update", { following: { handle: "x" } }, received)).toBeUndefined();
    expect(normalizeNotice("profile_update", "nope", received)).toBeUndefined();
    expect(normalizeNotice("tweet", fixtures["following_update"], received)).toBeUndefined();
  });

  it("reads a deletion from the cached shape, the live shape, and the bare id", () => {
    const cached = normalizeDeletion(fixtures["tweet_deleted_cached"], received);
    expect(cached).toEqual({
      id: "2104000000000000009",
      at: "2026-09-27T14:05:01.000Z",
      author: {
        handle: "firstsquawk",
        name: "First Squawk",
        avatarUrl: "https://pbs.twimg.com/fs.jpg",
        verified: false,
        followers: null,
        bio: null,
      },
      post: {
        id: "2104000000000000009",
        url: "https://x.com/firstsquawk/status/2104000000000000009",
        text: "BREAKING: something that was not true",
        mediaUrls: ["https://pbs.twimg.com/media/oops.jpg"],
        authorHandle: "firstsquawk",
        authorName: "First Squawk",
      },
    });
    const live = normalizeDeletion(fixtures["tweet_deleted_live"], received);
    expect(live).toMatchObject({
      id: "2104000000000000010",
      author: { handle: "az_intel_", name: "AZ Intel", verified: true },
      post: { text: "deleted scoop", url: "https://twitter.com/AZ_Intel_/status/2104000000000000010" },
    });
    expect(normalizeDeletion(fixtures["tweet_deleted_minimal"], received)).toEqual({
      id: "2104000000000000011",
      at: "2026-09-27T14:05:01.000Z",
      author: null,
      post: null,
    });
    expect(normalizeDeletion({}, received)).toBeUndefined();
  });
});
