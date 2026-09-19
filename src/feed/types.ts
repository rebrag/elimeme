/** "external" = non-Twitter items j7tracker mixes into the feed (e.g. Instagram posts); never launchable. */
export type TweetKind = "original" | "reply" | "retweet" | "quote" | "external";

/** The post a reply answers or a quote tweet wraps. */
export interface ParentTweet {
  id: string;
  url: string;
  /** Handle without the @. Lower-cased. */
  authorHandle: string;
  authorName: string;
  /** Profile picture, when the source carried one. */
  avatarUrl?: string | undefined;
  /** When it was posted (ISO), when the source said. */
  createdAt?: string | undefined;
  /** Empty until hydrated: the j7tracker payload only carries the parent's id and author. */
  text: string;
  mediaUrls: string[];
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
