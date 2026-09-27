import { platformOfUrl, type FeedPlatform } from "./platforms.js";
import type { ParentTweet, TweetAuthor, TweetEvent, TweetKind, TweetStats } from "./types.js";

/**
 * Normalizes j7tracker socket payloads (events "tweet" and "external_message", and the "initialTweets" backlog).
 *
 * Confirmed schema (captured Sept 2026):
 *   { id, createdAt (ms number, or ISO string for external items), type: "TWEET"|"REPLY"|"EXTERNAL"|...,
 *     author: { id, handle, name, avatar, verified, badge, parody, followersCount, createdAt? (X's date form),
 *       bio?, banner?, website?, ... }, text, isRetweet, isQuote, isReply, isSelfReply,
 *     replyTo, quotedTweet (each with text, media and metrics), originalAuthor,
 *     media: { images: string[], videos: [...] }, originalMedia, metrics: { likes, quotes, replies, retweets, views },
 *     tweetUrl, provider, label?, category? }
 *
 * Posts from the other platforms come on the same events as `type: "EXTERNAL"` (or "external_message") with
 * `source: "external"`, one of the flags `isTruthSocial | isInstagram | isTikTok | isYouTube | isBinanceSquare |
 * isTelegram`, a `platform` string, the post's link in `truthSocialUrl | instagramUrl | tiktokUrl | youtubeUrl |
 * binanceSquareUrl | telegramUrl` (`tweetUrl` usually repeats it), and `media { images, videos: [{ url, poster }],
 * thumbnails }` where the pictures may be strings or `{ url }` objects.
 *
 * A generic fallback handles flat/twitter-api shaped objects so fixtures from other sources still parse.
 */

export type Rec = Record<string, unknown>;

export function isRec(v: unknown): v is Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function str(v: unknown): string | undefined {
  if (typeof v === "string" && v.trim().length > 0) return v;
  if (typeof v === "number" || typeof v === "bigint") return String(v);
  return undefined;
}

export function pick(obj: Rec, keys: string[]): unknown {
  for (const k of keys) {
    if (k in obj && obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

export function pickStr(obj: Rec, keys: string[]): string | undefined {
  return str(pick(obj, keys));
}

function toDate(v: unknown, fallback: Date): Date {
  if (typeof v === "number" && Number.isFinite(v)) return new Date(v < 1e12 ? v * 1000 : v);
  if (typeof v === "string" && !Number.isNaN(Date.parse(v))) return new Date(v);
  return fallback;
}

export function isImageUrl(u: string): boolean {
  return /^https?:\/\//.test(u) && !/\.(mp4|m3u8|webm)(\?|$)/i.test(u);
}

/** A media entry is a URL string or an object naming one. */
function mediaUrl(entry: unknown, keys: string[]): string | undefined {
  if (typeof entry === "string") return entry;
  return isRec(entry) ? pickStr(entry, keys) : undefined;
}

/**
 * j7tracker shape: media: { images, thumbnails, videos: [{ url, poster }] } plus optional originalMedia for
 * retweets. Pictures are the images, the thumbnails and the videos' posters, each once.
 */
export function j7Media(obj: Rec): string[] {
  const out: string[] = [];
  for (const key of ["media", "originalMedia"]) {
    const m = obj[key];
    if (!isRec(m)) continue;
    for (const list of ["images", "thumbnails"]) {
      const entries = m[list];
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        const u = mediaUrl(entry, ["url", "media_url_https", "src"]);
        if (u && isImageUrl(u)) out.push(u);
      }
    }
    const videos = m["videos"];
    if (Array.isArray(videos)) {
      for (const video of videos) {
        const poster = isRec(video) ? pickStr(video, ["poster", "thumbnail", "preview_image_url"]) : undefined;
        if (poster && isImageUrl(poster)) out.push(poster);
      }
    }
  }
  return [...new Set(out)];
}

/** The videos themselves, for the play badge and the preview. */
export function j7Videos(obj: Rec): string[] {
  const out: string[] = [];
  for (const key of ["media", "originalMedia"]) {
    const m = obj[key];
    if (!isRec(m)) continue;
    const videos = m["videos"];
    if (!Array.isArray(videos)) continue;
    for (const video of videos) {
      const u = mediaUrl(video, ["url", "videoUrl", "src"]);
      if (u && /^https?:\/\//.test(u)) out.push(u);
    }
  }
  return [...new Set(out)];
}

const PLATFORM_FLAGS: [string, FeedPlatform][] = [
  ["isTruthSocial", "truth"],
  ["isInstagram", "instagram"],
  ["isTikTok", "tiktok"],
  ["isYouTube", "youtube"],
  ["isBinanceSquare", "bsq"],
  ["isTelegram", "telegram"],
];

const PLATFORM_URL_KEYS: [string, FeedPlatform][] = [
  ["truthSocialUrl", "truth"],
  ["instagramUrl", "instagram"],
  ["tiktokUrl", "tiktok"],
  ["youtubeUrl", "youtube"],
  ["binanceSquareUrl", "bsq"],
  ["telegramUrl", "telegram"],
];

/** j7tracker's `platform` strings, as its own test items spell them. */
const PLATFORM_WORDS: Record<string, FeedPlatform> = {
  x: "x",
  twitter: "x",
  "x (twitter)": "x",
  truth: "truth",
  truthsocial: "truth",
  "truth social": "truth",
  instagram: "instagram",
  ig: "instagram",
  tiktok: "tiktok",
  youtube: "youtube",
  "binance square": "bsq",
  bsq: "bsq",
  telegram: "telegram",
};

function isExternal(obj: Rec): boolean {
  const type = str(obj["type"])?.toUpperCase();
  return type === "EXTERNAL" || type === "EXTERNAL_MESSAGE" || str(obj["source"])?.toLowerCase() === "external";
}

/**
 * Which platform a payload is from: its own flag, then its `platform` word, then the host of the link it names;
 * an external item nobody recognizes is "other", anything else is X.
 */
function platformOf(obj: Rec): FeedPlatform {
  for (const [flag, platform] of PLATFORM_FLAGS) if (obj[flag] === true) return platform;
  const word = str(obj["platform"])?.trim().toLowerCase();
  if (word && PLATFORM_WORDS[word]) return PLATFORM_WORDS[word];
  for (const [key, platform] of PLATFORM_URL_KEYS) if (str(obj[key])) return platform;
  const linked = pickStr(obj, ["tweetUrl", "url"]);
  const fromUrl = linked ? platformOfUrl(linked) : undefined;
  if (fromUrl && (fromUrl !== "x" || !isExternal(obj))) return fromUrl;
  return isExternal(obj) ? "other" : "x";
}

/** The post's own link: the platform's field, then `tweetUrl`, then X's form. */
function postUrl(obj: Rec, platform: FeedPlatform, handle: string, id: string): string {
  for (const [key, p] of PLATFORM_URL_KEYS) {
    if (p === platform) {
      const u = str(obj[key]);
      if (u) return u;
    }
  }
  return pickStr(obj, ["tweetUrl", "url"]) ?? `https://x.com/${handle}/status/${id}`;
}

const AVATAR_KEYS = ["avatar", "profile_image_url_https", "profile_image_url", "avatarUrl"];

export function avatarOf(author: Rec | undefined): string | undefined {
  const url = author ? pickStr(author, AVATAR_KEYS) : undefined;
  return url && isImageUrl(url) ? url : undefined;
}

/** The blue check as the payload states it; undefined when it says nothing either way. */
export function verifiedOf(obj: Rec | undefined): boolean | undefined {
  const v = obj?.["verified"];
  return typeof v === "boolean" ? v : undefined;
}

/** A whole, non-negative count; undefined for anything else. */
export function countOf(v: unknown): number | undefined {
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
  const platform = platformOf(obj);
  // A post from another platform is "external" whatever its own flags say: no rule may fire on it.
  const kind: TweetKind = platform === "x" ? j7Kind(obj) : "external";
  return {
    id,
    url: postUrl(obj, platform, cleanHandle, id),
    authorHandle: cleanHandle,
    authorName: pickStr(author, ["name"]) ?? handle,
    avatarUrl: avatarOf(author),
    verified: verifiedOf(author),
    label: str(obj["label"]),
    followers: followersOf(author),
    joinedAt: joinedAtOf(author),
    text,
    mediaUrls: j7Media(obj),
    videoUrls: j7Videos(obj),
    kind,
    platform,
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
    videoUrls: [],
    kind: inferKindGeneric(obj, text),
    platform: "x",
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
