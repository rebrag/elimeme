import type { TweetEvent, TweetKind } from "./types.js";

/**
 * Best-effort normalizer for j7tracker socket payloads.
 * The exact schema is confirmed against captured fixtures (see README "Capturing the feed");
 * this handles the field names seen in the j7tracker bundle plus common aliases.
 */

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  if (typeof v === "string" && v.trim().length > 0) return v;
  if (typeof v === "number" || typeof v === "bigint") return String(v);
  return undefined;
}

function pick(obj: Rec, keys: string[]): unknown {
  for (const k of keys) {
    if (k in obj && obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

function pickStr(obj: Rec, keys: string[]): string | undefined {
  return str(pick(obj, keys));
}

function collectMedia(obj: Rec): string[] {
  const out = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v === "string" && /^https?:\/\//.test(v)) out.add(v);
    else if (Array.isArray(v)) v.forEach(add);
    else if (isRec(v)) {
      for (const k of ["media_url_https", "media_url", "url", "src", "image", "image_url", "preview_image_url"]) {
        const val = v[k];
        if (typeof val === "string") {
          out.add(val);
          break;
        }
      }
    }
  };
  for (const k of [
    "media",
    "tweet_media",
    "images",
    "image_urls",
    "media_urls",
    "photos",
    "extended_entities",
    "entities",
  ]) {
    const v = obj[k];
    if (isRec(v) && "media" in v) add(v["media"]);
    else add(v);
  }
  return [...out].filter((u) => !/\.(mp4|m3u8)(\?|$)/i.test(u));
}

function inferKind(obj: Rec, text: string): TweetKind {
  const kinds = pick(obj, ["tweet_kinds", "kinds", "kind", "type", "tweet_type"]);
  const kindText = (Array.isArray(kinds) ? kinds.join(" ") : (str(kinds) ?? "")).toLowerCase();
  if (/retweet|\brt\b/.test(kindText) || /^RT @/.test(text)) return "retweet";
  if (/quote/.test(kindText) || pick(obj, ["tweetedQuote", "quoted_tweet", "quoted_status_id", "quote_tweet"]))
    return "quote";
  if (/reply/.test(kindText) || pick(obj, ["tweetedReplyTo", "in_reply_to_status_id", "in_reply_to", "reply_to"]))
    return "reply";
  return "original";
}

function unwrap(payload: unknown): Rec | undefined {
  if (!isRec(payload)) return undefined;
  for (const k of ["tweet", "data", "tweetData", "payload"]) {
    const inner = payload[k];
    if (
      isRec(inner) &&
      (pickStr(inner, ["tweet_id", "tweetId", "id", "id_str"]) || pickStr(inner, ["tweet_text", "text", "full_text"]))
    ) {
      return { ...payload, ...inner };
    }
  }
  return payload;
}

export function normalizeTweet(payload: unknown, receivedAt: Date = new Date()): TweetEvent | undefined {
  const obj = unwrap(payload);
  if (!obj) return undefined;
  const text = pickStr(obj, ["tweet_text", "tweetedContent", "text", "full_text", "content", "tweetText"]);
  const id = pickStr(obj, ["tweet_id", "tweetId", "id_str", "id"]);
  const user = pick(obj, ["user", "author", "tweet_author", "tweetedUser"]);
  const userRec = isRec(user) ? user : undefined;
  const handle =
    pickStr(obj, [
      "twitter_username",
      "username",
      "screen_name",
      "handle",
      "twitterHandle",
      "author_handle",
      "author_username",
    ]) ??
    (userRec ? pickStr(userRec, ["screen_name", "username", "handle", "twitterHandle"]) : undefined) ??
    (typeof user === "string" ? user : undefined);
  if (!text || !id || !handle) return undefined;
  const authorName =
    pickStr(obj, ["tweet_author", "author_name", "name", "display_name", "displayName"]) ??
    (userRec ? pickStr(userRec, ["name", "display_name"]) : undefined) ??
    handle;
  const cleanHandle = handle.replace(/^@/, "").toLowerCase();
  const url = pickStr(obj, ["tweetUrl", "tweet_url", "url", "link"]) ?? `https://x.com/${cleanHandle}/status/${id}`;
  const createdRaw = pick(obj, ["created_at", "createdAt", "tweetTime", "timestamp", "time"]);
  let createdAt = receivedAt;
  if (typeof createdRaw === "number") createdAt = new Date(createdRaw < 1e12 ? createdRaw * 1000 : createdRaw);
  else if (typeof createdRaw === "string" && !Number.isNaN(Date.parse(createdRaw))) createdAt = new Date(createdRaw);
  return {
    id,
    url,
    authorHandle: cleanHandle,
    authorName,
    text,
    mediaUrls: collectMedia(obj),
    kind: inferKind(obj, text),
    createdAt,
    receivedAt,
    raw: payload,
  };
}
