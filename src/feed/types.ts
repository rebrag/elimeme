import type { FeedPlatform } from "./platforms.js";

export type { FeedPlatform };

/**
 * "external" = a post from any platform but X (Truth Social, Instagram, TikTok, YouTube, Binance Square, Telegram);
 * shown in the feed, never launchable by a rule.
 */
export type TweetKind = "original" | "reply" | "retweet" | "quote" | "external";

/** Engagement counts, each null when the source did not carry it (X's embed endpoint never says the views). */
export interface TweetStats {
  likes: number | null;
  replies: number | null;
  retweets: number | null;
  views: number | null;
}

/** An X account as a profile lookup last saw it; each field null when the source did not say. */
export interface AuthorProfile {
  followers: number | null;
  /** When the account was created (ISO). */
  joinedAt: string | null;
}

/** The account whose post a repost repeats, as far as the feed described it. */
export interface TweetAuthor {
  /** Handle without the @. Lower-cased. */
  handle: string;
  name: string;
  avatarUrl?: string | undefined;
  verified?: boolean | undefined;
}

/** The post a reply answers or a quote tweet wraps. */
export interface ParentTweet {
  id: string;
  url: string;
  /** Handle without the @. Lower-cased. */
  authorHandle: string;
  authorName: string;
  /** Profile picture, when the source carried one. */
  avatarUrl?: string | undefined;
  /** Blue check, when the source said. */
  verified?: boolean | undefined;
  /** When it was posted (ISO), when the source said. */
  createdAt?: string | undefined;
  /** Empty until hydrated: the j7tracker payload only carries the parent's id and author. */
  text: string;
  mediaUrls: string[];
  /** Engagement counts, when the source carried them (X's embed endpoint does; the feed does not). */
  stats?: TweetStats | undefined;
}

/** A post as X's public embed endpoint describes it: a parent with its own parent, counts and context. */
export interface TweetDetail extends ParentTweet {
  verified: boolean;
  stats: TweetStats;
  kind: "original" | "reply" | "quote";
  /** Who the post answers, from the reply fields; the nested post itself may still be absent (deleted). */
  replyTo: { handle: string; id: string } | null;
  /** The quoted post (kind quote) or the post answered (kind reply), when the payload nested it. */
  parent: ParentTweet | null;
}

export interface TweetEvent {
  /** Tweet id as a string (snowflake). */
  id: string;
  url: string;
  /** Handle without the @. Lower-cased. */
  authorHandle: string;
  authorName: string;
  /** Profile picture, when the feed carried one. */
  avatarUrl?: string | undefined;
  /** Blue check, when the feed said. */
  verified?: boolean | undefined;
  /** How j7tracker labels the account, such as "Crypto trader / KOL"; the feed's stand-in for a bio. */
  label?: string | undefined;
  /** The author's follower count as the feed reported it with the tweet. */
  followers?: number | undefined;
  /** When the author's account was created (ISO); the feed says so for a few accounts only. */
  joinedAt?: string | undefined;
  text: string;
  /** Pictures, and the posters or thumbnails of videos. */
  mediaUrls: string[];
  /** Video files, which the feed carries for the non-X platforms. Absent means none. */
  videoUrls?: string[] | undefined;
  kind: TweetKind;
  /** Which platform the post is from; absent means X (the generic fallback and older callers say nothing). */
  platform?: FeedPlatform | undefined;
  /** Set for replies and quotes when the feed identifies the parent post. */
  parent?: ParentTweet | undefined;
  /**
   * For a retweet: who wrote the post. The feed names the account that reposted it as the author (rules match on
   * that account), while the id, the text and the pictures are the original post's.
   */
  originalAuthor?: TweetAuthor | undefined;
  createdAt: Date;
  /** Wall-clock time when the feed delivered it; used for latency reporting. */
  receivedAt: Date;
  /** Raw payload kept for debugging and fixture capture. */
  raw: unknown;
}
