/** "external" = non-Twitter items j7tracker mixes into the feed (e.g. Instagram posts); never launchable. */
export type TweetKind = "original" | "reply" | "retweet" | "quote" | "external";

/** Engagement counts, each null when the source did not carry it. */
export interface TweetStats {
  likes: number | null;
  replies: number | null;
  retweets: number | null;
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
  text: string;
  mediaUrls: string[];
  kind: TweetKind;
  /** Set for replies and quotes when the feed identifies the parent post. */
  parent?: ParentTweet | undefined;
  createdAt: Date;
  /** Wall-clock time when the feed delivered it; used for latency reporting. */
  receivedAt: Date;
  /** Raw payload kept for debugging and fixture capture. */
  raw: unknown;
}
