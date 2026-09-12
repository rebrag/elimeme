/** "external" = non-Twitter items j7tracker mixes into the feed (e.g. Instagram posts); never launchable. */
export type TweetKind = "original" | "reply" | "retweet" | "quote" | "external";

export interface TweetEvent {
  /** Tweet id as a string (snowflake). */
  id: string;
  url: string;
  /** Handle without the @. Lower-cased. */
  authorHandle: string;
  authorName: string;
  text: string;
  mediaUrls: string[];
  kind: TweetKind;
  createdAt: Date;
  /** Wall-clock time when the feed delivered it; used for latency reporting. */
  receivedAt: Date;
  /** Raw payload kept for debugging and fixture capture. */
  raw: unknown;
}
