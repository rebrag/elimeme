import type { FeedNotice, FeedPost, FeedStatus } from "../../src/dashboard/types.js";

/** A Truth Social post the way the dashboard's feed keeps it, for tests that deploy from or stream it. */
export const truthPost: FeedPost = {
  type: "post",
  id: "115287001234567890",
  url: "https://truthsocial.com/@realDonaldTrump/posts/115287001234567890",
  text: "THE GREATEST TARIFF OF ALL TIME. MAKE STEEL GREAT AGAIN!",
  authorName: "Donald J. Trump",
  authorHandle: "realdonaldtrump",
  avatarUrl: "https://static.truthsocial.com/accounts/avatars/original/trump.png",
  verified: true,
  mediaUrls: ["https://static.truthsocial.com/media/steel.jpg"],
  videoUrls: [],
  kind: "external",
  platform: "truth",
  originalAuthor: null,
  label: null,
  followers: 10_500_000,
  joinedAt: null,
  createdAt: "2026-09-27T14:00:00.000Z",
  receivedAt: "2026-09-27T14:00:02.000Z",
  parent: null,
  backlog: false,
  deletedAt: null,
};

export const followNotice: FeedNotice = {
  type: "follow",
  id: "follow_elonmusk_1",
  at: "2026-09-27T14:05:00.000Z",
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
    avatarUrl: null,
    verified: true,
    followers: 3_000_000,
    bio: "AI is cool i guess",
  },
  before: null,
  post: null,
};

export const feedStatus: FeedStatus = {
  connected: true,
  connectedAt: "2026-09-27T13:59:00.000Z",
  lastEventAt: "2026-09-27T14:05:01.000Z",
  lastItemAt: "2026-09-27T14:05:01.000Z",
  error: null,
};
