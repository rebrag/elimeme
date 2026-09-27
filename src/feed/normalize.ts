import type { ParentTweet, TweetAuthor, TweetEvent, TweetKind, TweetStats } from "./types.js";

/**
 * Normalizes j7tracker socket payloads (event "tweet" and the "initialTweets" backlog).
 *
 * Confirmed schema (captured Sept 2026):
 *   { id, createdAt (ms number, or ISO string for external items), type: "TWEET"|"REPLY"|"EXTERNAL"|...,
 *     author: { id, handle, name, avatar, verified, badge, parody, followersCount, createdAt? (X's date form),
 *       bio?, banner?, website?, ... }, text, isRetweet, isQuote, isReply, isSelfReply,
 *     replyTo, quotedTweet (each with text, media and metrics), originalAuthor,
 *     media: { images: string[], videos: [...] }, originalMedia, metrics: { likes, quotes, replies, retweets, views },
 *     tweetUrl, provider, label?, category? }
 *
 * A generic fallback handles flat/twitter-api shaped objects so fixtures from other sources still parse.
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

function toDate(v: unknown, fallback: Date): Date {
  if (typeof v === "number" && Number.isFinite(v)) return new Date(v < 1e12 ? v * 1000 : v);
  if (typeof v === "string" && !Number.isNaN(Date.parse(v))) return new Date(v);
  return fallback;
}

function isImageUrl(u: string): boolean {
  return /^https?:\/\//.test(u) && !/\.(mp4|m3u8|webm)(\?|$)/i.test(u);
}

/** j7tracker shape: media: { images: string[] } plus optional originalMedia for retweets. */
function j7Media(obj: Rec): string[] {
  const out: string[] = [];
  for (const key of ["media", "originalMedia"]) {
    const m = obj[key];
    if (!isRec(m)) continue;
    const images = m["images"];
    if (!Array.isArray(images)) continue;
    for (const img of images) {
      if (typeof img === "string" && isImageUrl(img)) out.push(img);
      else if (isRec(img)) {
        const u = pickStr(img, ["url", "media_url_https", "src"]);
        if (u && isImageUrl(u)) out.push(u);
      }
    }
  }
  return [...new Set(out)];
}

const AVATAR_KEYS = ["avatar", "profile_image_url_https", "profile_image_url", "avatarUrl"];

function avatarOf(author: Rec | undefined): string | undefined {
  const url = author ? pickStr(author, AVATAR_KEYS) : undefined;
  return url && isImageUrl(url) ? url : undefined;
}

/** The blue check as the payload states it; undefined when it says nothing either way. */
function verifiedOf(obj: Rec | undefined): boolean | undefined {
  const v = obj?.["verified"];
  return typeof v === "boolean" ? v : undefined;
}

/** A whole, non-negative count; undefined for anything else. */
function countOf(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined;
}

/** The author's follower count, which j7tracker sends with every tweet. */
function followersOf(author: Rec): number | undefined {
  return countOf(pick(author, ["followersCount", "followers_count", "followers"]));
}

/** When the account was created: j7tracker says so for some authors, in X's "Wed May 05 12:03:43 +0000 2021" form. */
function joinedAtOf(author: Rec): string | undefined {
  const v = author["createdAt"];
  if (typeof v !== "string" && typeof v !== "number") return undefined;
  const ms = typeof v === "number" ? v : Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

/** j7tracker's `metrics: { likes, quotes, replies, retweets, views }`; absent on payloads without it. */
function metricsOf(obj: Rec): TweetStats | undefined {
  const m = obj["metrics"];
  if (!isRec(m)) return undefined;
  const stats = {
    likes: countOf(m["likes"]) ?? null,
    replies: countOf(m["replies"]) ?? null,
    retweets: countOf(m["retweets"]) ?? null,
    views: countOf(m["views"]) ?? null,
  };
  return Object.values(stats).every((v) => v === null) ? undefined : stats;
}

function j7Kind(obj: Rec): TweetKind {
  const type = str(obj["type"])?.toUpperCase();
  if (type === "EXTERNAL") return "external";
  if (obj["isRetweet"] === true || type === "RETWEET") return "retweet";
  if (obj["isQuote"] === true || type === "QUOTE") return "quote";
  if (obj["isReply"] === true || type === "REPLY") return "reply";
  return "original";
}

/**
 * replyTo / quotedTweet carry { id, handle, name } (text and media are usually absent);
 * the launcher hydrates the rest through the syndication lookup.
 */
function j7Parent(obj: Rec, kind: TweetKind): ParentTweet | undefined {
  const key = kind === "reply" ? "replyTo" : kind === "quote" ? "quotedTweet" : undefined;
  if (!key) return undefined;
  const p = obj[key];
  if (!isRec(p)) return undefined;
  const author = isRec(p["author"]) ? p["author"] : undefined;
  const id = pickStr(p, ["id", "id_str", "tweetId"]);
  const handle =
    pickStr(p, ["handle", "screen_name", "username"]) ??
    (author ? pickStr(author, ["handle", "screen_name", "username"]) : undefined);
  if (!id || !handle) return undefined;
  const authorHandle = handle.replace(/^@/, "").toLowerCase();
  return {
    id,
    url: pickStr(p, ["tweetUrl", "url"]) ?? `https://x.com/${authorHandle}/status/${id}`,
    authorHandle,
    authorName: pickStr(p, ["name"]) ?? (author ? pickStr(author, ["name"]) : undefined) ?? handle,
    avatarUrl: avatarOf(author) ?? avatarOf(p),
    verified: verifiedOf(author) ?? verifiedOf(p),
    text: str(p["text"]) ?? "",
    mediaUrls: j7Media(p),
    stats: metricsOf(p),
  };
}

/** A retweet's `originalAuthor`: the account whose post it repeats; undefined when it names no handle. */
function j7OriginalAuthor(obj: Rec): TweetAuthor | undefined {
  const o = obj["originalAuthor"];
  if (!isRec(o)) return undefined;
  const handle = pickStr(o, ["handle", "screen_name", "username"]);
  if (!handle) return undefined;
  return {
    handle: handle.replace(/^@/, "").toLowerCase(),
    name: pickStr(o, ["name"]) ?? handle,
    avatarUrl: avatarOf(o),
    verified: verifiedOf(o),
  };
}

function normalizeJ7(obj: Rec, receivedAt: Date): TweetEvent | undefined {
  const author = obj["author"];
  if (!isRec(author)) return undefined;
  const handle = pickStr(author, ["handle", "screen_name", "username"]);
  const id = pickStr(obj, ["id"]);
  const text = str(obj["text"]) ?? "";
  if (!handle || !id) return undefined;
  const cleanHandle = handle.replace(/^@/, "").toLowerCase();
  const kind = j7Kind(obj);
  const url = pickStr(obj, ["tweetUrl", "url"]) ?? `https://x.com/${cleanHandle}/status/${id}`;
  return {
    id,
    url,
    authorHandle: cleanHandle,
    authorName: pickStr(author, ["name"]) ?? handle,
    avatarUrl: avatarOf(author),
    verified: verifiedOf(author),
    label: str(obj["label"]),
    followers: followersOf(author),
    joinedAt: joinedAtOf(author),
    text,
    mediaUrls: j7Media(obj),
    kind,
    parent: j7Parent(obj, kind),
    originalAuthor: kind === "retweet" ? j7OriginalAuthor(obj) : undefined,
    createdAt: toDate(obj["createdAt"], receivedAt),
    receivedAt,
    raw: obj,
  };
}

/* ---------- generic fallback (flat / twitter-api shaped payloads) ---------- */

function collectMediaGeneric(obj: Rec): string[] {
  const out = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v === "string" && isImageUrl(v)) out.add(v);
    else if (Array.isArray(v)) v.forEach(add);
    else if (isRec(v)) {
      for (const k of ["media_url_https", "media_url", "url", "src", "image", "image_url", "preview_image_url"]) {
        const val = v[k];
        if (typeof val === "string") {
          if (isImageUrl(val)) out.add(val);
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
  return [...out];
}

function inferKindGeneric(obj: Rec, text: string): TweetKind {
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

function normalizeGeneric(obj: Rec, receivedAt: Date): TweetEvent | undefined {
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
  return {
    id,
    url: pickStr(obj, ["tweetUrl", "tweet_url", "url", "link"]) ?? `https://x.com/${cleanHandle}/status/${id}`,
    authorHandle: cleanHandle,
    authorName,
    avatarUrl: avatarOf(userRec) ?? avatarOf(obj),
    verified: verifiedOf(userRec),
    text,
    mediaUrls: collectMediaGeneric(obj),
    kind: inferKindGeneric(obj, text),
    createdAt: toDate(pick(obj, ["created_at", "createdAt", "tweetTime", "timestamp", "time"]), receivedAt),
    receivedAt,
    raw: obj,
  };
}

export function normalizeTweet(payload: unknown, receivedAt: Date = new Date()): TweetEvent | undefined {
  const obj = unwrap(payload);
  if (!obj) return undefined;
  if (isRec(obj["author"]) && typeof obj["id"] !== "undefined") {
    const j7 = normalizeJ7(obj, receivedAt);
    if (j7) return j7;
  }
  return normalizeGeneric(obj, receivedAt);
}
