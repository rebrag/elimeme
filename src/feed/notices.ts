/**
 * The socket events that are not posts, as j7tracker's own client turns them into feed rows: a tracked account
 * changed its profile, pinned or unpinned a post, followed or unfollowed someone, or deleted a post.
 *
 * Confirmed shapes (from the j7tracker web bundle, Sept 2026):
 *   following_update    { id?, user, following }        unfollowing_update  { user, unfollowing }
 *   profile_update      { user, before: { profile }, privated?, unprivated? }
 *   profile_pinned_update { user, pinned: [] }          profile_unpinned_update { user, unpinned: [] }
 *   tweet_deleted       { id, tweet? | deletedTweet?, author?, type?, subtweet?, reply? }
 * where an account is { handle, name?, avatar?, verified?, followersCount?, metrics?: { followers },
 * profile?: { name, avatar, description: string | { text }, location, banner, url: { url }, badge } } and the cached
 * shape of a deleted post uses `author.profile.name`, `body.text` and media arrays of plain strings.
 */
import { avatarOf, countOf, isRec, j7Media, pick, pickStr, str, type Rec } from "./normalize.js";

export type FeedNoticeType = "deleted" | "profile" | "pinned" | "follow" | "unfollow";

/** An account as a notice names it. */
export interface NoticeAccount {
  /** Handle without the @, lower-cased. */
  handle: string;
  name: string;
  avatarUrl: string | null;
  verified: boolean;
  followers: number | null;
  bio: string | null;
}

/** A post a notice is about (the one deleted or pinned), as far as the event described it. */
export interface NoticePost {
  id: string;
  url: string;
  text: string;
  mediaUrls: string[];
  authorHandle: string;
  authorName: string;
}

export interface FeedNotice {
  type: FeedNoticeType;
  /** The event's own id when it had one, else made from the type, the handle and the time. */
  id: string;
  /** When it happened (ISO) and when the feed delivered it. */
  at: string;
  receivedAt: string;
  author: NoticeAccount;
  /** What j7tracker's feed row would say: "followed @x", "updated: name, bio", "deleted a post". */
  text: string;
  /** For a profile change: the fields that changed; for a pin: ["pinned post"] or ["unpinned post"]. */
  changes: string[];
  /** The account followed or unfollowed. */
  target: NoticeAccount | null;
  /** For a profile change: the account as it was before. */
  before: NoticeAccount | null;
  /** The post deleted or pinned, when the event carried it. */
  post: NoticePost | null;
}

/** The socket events this module reads, besides tweet_deleted which the feed client hands over as a removal. */
export const NOTICE_EVENTS = [
  "profile_update",
  "profile_pinned_update",
  "profile_unpinned_update",
  "following_update",
  "unfollowing_update",
] as const;
export type NoticeEvent = (typeof NOTICE_EVENTS)[number];

export function isNoticeEvent(event: string): event is NoticeEvent {
  return (NOTICE_EVENTS as readonly string[]).includes(event);
}

function profileOf(account: Rec): Rec | undefined {
  const p = account["profile"];
  return isRec(p) ? p : undefined;
}

function bioOf(profile: Rec | undefined, account: Rec): string | null {
  const raw = profile?.["description"] ?? account["bio"] ?? account["description"];
  if (typeof raw === "string") return raw.trim() || null;
  if (isRec(raw)) return str(raw["text"])?.trim() ?? null;
  return null;
}

function followersOf(account: Rec): number | null {
  const metrics = account["metrics"];
  return countOf(isRec(metrics) ? metrics["followers"] : undefined) ?? countOf(account["followersCount"]) ?? null;
}

/** An account from any of the shapes above; undefined without a handle. */
export function noticeAccount(value: unknown): NoticeAccount | undefined {
  if (!isRec(value)) return undefined;
  const handle = pickStr(value, ["handle", "screen_name", "username"]);
  if (!handle) return undefined;
  const profile = profileOf(value);
  const clean = handle.replace(/^@/, "").toLowerCase();
  return {
    handle: clean,
    name: (profile ? str(profile["name"]) : undefined) ?? str(value["name"]) ?? handle,
    avatarUrl: avatarOf(profile) ?? avatarOf(value) ?? null,
    verified: value["verified"] === true,
    followers: followersOf(value),
    bio: bioOf(profile, value),
  };
}

/** A post from either the live shape (`text`, `media.images`) or the cached one (`body.text`, string arrays). */
export function noticePost(value: unknown, fallbackAuthor?: NoticeAccount): NoticePost | undefined {
  if (!isRec(value)) return undefined;
  const id = pickStr(value, ["id", "id_str", "tweetId"]);
  if (!id) return undefined;
  const body = value["body"];
  const author = noticeAccount(value["author"]) ?? fallbackAuthor;
  const handle = author?.handle ?? "";
  return {
    id,
    url: pickStr(value, ["tweetUrl", "url"]) ?? (handle ? `https://x.com/${handle}/status/${id}` : ""),
    text: str(value["text"]) ?? (isRec(body) ? str(body["text"]) : undefined) ?? "",
    mediaUrls: j7Media(value),
    authorHandle: handle,
    authorName: author?.name ?? handle,
  };
}

const PROFILE_FIELDS: [string, (profile: Rec) => unknown][] = [
  ["name", (p) => p["name"]],
  ["bio", (p) => (isRec(p["description"]) ? p["description"]["text"] : p["description"])],
  ["location", (p) => p["location"]],
  ["avatar", (p) => p["avatar"]],
  ["banner", (p) => p["banner"]],
  ["website", (p) => (isRec(p["url"]) ? p["url"]["url"] : p["url"])],
];

function noticeId(payload: Rec, type: FeedNoticeType, handle: string, receivedAt: Date): string {
  return str(payload["id"]) ?? `${type}_${handle}_${receivedAt.getTime()}`;
}

function at(payload: Rec, receivedAt: Date): string {
  const raw = pick(payload, ["createdAt", "at", "timestamp"]);
  if (typeof raw === "number" && Number.isFinite(raw)) return new Date(raw < 1e12 ? raw * 1000 : raw).toISOString();
  if (typeof raw === "string" && !Number.isNaN(Date.parse(raw))) return new Date(raw).toISOString();
  return receivedAt.toISOString();
}

/** One of the five profile and follow events as a notice; undefined when the payload names no account. */
export function normalizeNotice(
  event: string,
  payload: unknown,
  receivedAt: Date = new Date(),
): FeedNotice | undefined {
  if (!isNoticeEvent(event) || !isRec(payload)) return undefined;
  const author = noticeAccount(payload["user"]);
  if (!author) return undefined;
  const base = {
    at: at(payload, receivedAt),
    receivedAt: receivedAt.toISOString(),
    author,
    target: null,
    before: null,
    post: null,
    changes: [] as string[],
  };
  switch (event) {
    case "following_update":
    case "unfollowing_update": {
      const type = event === "following_update" ? "follow" : "unfollow";
      const target = noticeAccount(payload[type === "follow" ? "following" : "unfollowing"]);
      if (!target) return undefined;
      return {
        ...base,
        type,
        id: noticeId(payload, type, author.handle, receivedAt),
        text: `${type === "follow" ? "followed" : "unfollowed"} @${target.handle}`,
        target,
      };
    }
    case "profile_update": {
      const user = payload["user"] as Rec;
      const after = profileOf(user) ?? {};
      const beforeRec = isRec(payload["before"]) ? payload["before"] : undefined;
      const beforeProfile = beforeRec ? (profileOf(beforeRec) ?? {}) : undefined;
      const changes = beforeProfile
        ? PROFILE_FIELDS.filter(([, read]) => read(after) !== read(beforeProfile)).map(([name]) => name)
        : [];
      const privacy = payload["unprivated"]
        ? "unprivated their account"
        : payload["privated"]
          ? "privated their account"
          : null;
      const text = privacy
        ? changes.length > 0
          ? `${privacy} · ${changes.join(", ")}`
          : privacy
        : changes.length > 0
          ? `updated: ${changes.join(", ")}`
          : "updated their profile";
      return {
        ...base,
        type: "profile",
        id: noticeId(payload, "profile", author.handle, receivedAt),
        text,
        changes,
        before: beforeRec ? (noticeAccount({ handle: author.handle, ...beforeRec }) ?? null) : null,
      };
    }
    case "profile_pinned_update":
    case "profile_unpinned_update": {
      const pinned = event === "profile_pinned_update";
      const list = payload[pinned ? "pinned" : "unpinned"];
      const first: unknown = Array.isArray(list) ? list[0] : undefined;
      return {
        ...base,
        type: "pinned",
        id: noticeId(payload, "pinned", author.handle, receivedAt),
        text: pinned ? "pinned a post" : "unpinned a post",
        changes: [pinned ? "pinned post" : "unpinned post"],
        post: noticePost(first, author) ?? null,
      };
    }
  }
}

/** What a tweet_deleted event says about the post; the feed client fills in what it knows itself. */
export interface Deletion {
  id: string;
  at: string;
  author: NoticeAccount | null;
  post: NoticePost | null;
}

export function normalizeDeletion(payload: unknown, receivedAt: Date = new Date()): Deletion | undefined {
  if (!isRec(payload)) return undefined;
  const id = pickStr(payload, ["id", "tweetId"]);
  if (!id) return undefined;
  const source = isRec(payload["tweet"])
    ? payload["tweet"]
    : isRec(payload["deletedTweet"])
      ? payload["deletedTweet"]
      : payload;
  const author = noticeAccount(source["author"]) ?? noticeAccount(payload["author"]) ?? null;
  const post = noticePost({ ...source, id }, author ?? undefined) ?? null;
  return {
    id,
    at: at(payload, receivedAt),
    author,
    post: post && (post.text || post.mediaUrls.length > 0) ? post : null,
  };
}
