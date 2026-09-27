/**
 * What the Feed panel remembers about this browser: which posts to show, which accounts and words to alert on and
 * how, which accounts to pin. Kept in localStorage (each browser its own, like j7tracker); the functions here are
 * pure so the choices are testable without a page.
 */
import type { FeedItem, FeedPost } from "../../../src/dashboard/types.js";
import { FEED_PLATFORMS, isFeedPlatform, type FeedPlatform } from "../../../src/feed/platforms.js";

export const STORAGE_KEY = "elimeme.feed.prefs";

export const SOUND_IDS = ["beep", "ding", "chime", "coin", "buzz", "alarm"] as const;
export type SoundId = (typeof SOUND_IDS)[number];
/** A sound for an account or a word: one of the built-in ones, spoken, silent, or null for the default. */
export type SoundChoice = SoundId | "speak" | "none" | null;

export const HIGHLIGHT_COLORS = ["red", "orange", "yellow", "green", "cyan", "blue", "purple", "pink", "gold"] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];

export const KIND_KEYS = ["replies", "reposts", "quotes", "deleted", "profile", "follows"] as const;
export type KindKey = (typeof KIND_KEYS)[number];
export const KIND_LABELS: Record<KindKey, string> = {
  replies: "Replies",
  reposts: "Reposts",
  quotes: "Quotes",
  deleted: "Deleted posts",
  profile: "Profile changes",
  follows: "Follows",
};

export interface AccountPref {
  sound: SoundChoice;
  color: HighlightColor | null;
  /** Posts by the account stay at the top for `pinSeconds`. */
  pin: boolean;
}

export interface KeywordPref {
  word: string;
  /** `exact` matches the word on its own; `contains` matches it inside other words too. */
  match: "contains" | "exact";
  sound: SoundChoice;
  color: HighlightColor | null;
}

export interface FeedPrefs {
  version: 1;
  sound: {
    enabled: boolean;
    /** 0 to 1. */
    volume: number;
    /** `all`: every post sounds (the default sound unless the account has its own); `listed`: listed accounts only. */
    mode: "all" | "listed";
    defaultSound: SoundId;
    /** Say who posted instead of, or on top of, the sound: "Elon Musk posted". */
    speak: boolean;
  };
  /** By handle, lower-cased without the @. */
  accounts: Record<string, AccountPref>;
  keywords: KeywordPref[];
  pinSeconds: number;
  filters: {
    platforms: Record<FeedPlatform, boolean>;
    kinds: Record<KindKey, boolean>;
    /** Handles whose rows are hidden. */
    hidden: string[];
  };
}

export const DEFAULT_PREFS: FeedPrefs = {
  version: 1,
  sound: { enabled: false, volume: 0.6, mode: "listed", defaultSound: "ding", speak: false },
  accounts: {},
  keywords: [],
  pinSeconds: 25,
  filters: {
    platforms: Object.fromEntries(FEED_PLATFORMS.map((p) => [p, true])) as Record<FeedPlatform, boolean>,
    kinds: Object.fromEntries(KIND_KEYS.map((k) => [k, true])) as Record<KindKey, boolean>,
    hidden: [],
  },
};

export function normalizeHandle(handle: string): string {
  return handle.replace(/[@\s]+/g, "").toLowerCase();
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function soundChoice(v: unknown): SoundChoice {
  if (v === null || v === undefined) return null;
  if (v === "none" || v === "speak") return v;
  return (SOUND_IDS as readonly string[]).includes(v as string) ? (v as SoundId) : null;
}

function color(v: unknown): HighlightColor | null {
  return (HIGHLIGHT_COLORS as readonly string[]).includes(v as string) ? (v as HighlightColor) : null;
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback;
}

/** Whatever was stored, brought to the current shape; anything missing or malformed takes the default. */
export function normalizePrefs(raw: unknown): FeedPrefs {
  const r = isRecord(raw) ? raw : {};
  const sound = isRecord(r["sound"]) ? r["sound"] : {};
  const accounts: Record<string, AccountPref> = {};
  if (isRecord(r["accounts"])) {
    for (const [handle, value] of Object.entries(r["accounts"])) {
      const h = normalizeHandle(handle);
      if (!h || !isRecord(value)) continue;
      accounts[h] = {
        sound: soundChoice(value["sound"]),
        color: color(value["color"]),
        pin: bool(value["pin"], false),
      };
    }
  }
  const keywords: KeywordPref[] = [];
  if (Array.isArray(r["keywords"])) {
    for (const value of r["keywords"]) {
      if (!isRecord(value) || typeof value["word"] !== "string") continue;
      const word = value["word"].trim();
      if (!word || keywords.some((k) => k.word.toLowerCase() === word.toLowerCase())) continue;
      keywords.push({
        word,
        match: value["match"] === "exact" ? "exact" : "contains",
        sound: soundChoice(value["sound"]),
        color: color(value["color"]),
      });
    }
  }
  const filters = isRecord(r["filters"]) ? r["filters"] : {};
  const platforms = isRecord(filters["platforms"]) ? filters["platforms"] : {};
  const kinds = isRecord(filters["kinds"]) ? filters["kinds"] : {};
  const volume =
    typeof sound["volume"] === "number" ? Math.min(1, Math.max(0, sound["volume"])) : DEFAULT_PREFS.sound.volume;
  const pinSeconds =
    typeof r["pinSeconds"] === "number" && Number.isFinite(r["pinSeconds"])
      ? Math.min(600, Math.max(5, Math.round(r["pinSeconds"])))
      : DEFAULT_PREFS.pinSeconds;
  const defaultSound = soundChoice(sound["defaultSound"]);
  return {
    version: 1,
    sound: {
      enabled: bool(sound["enabled"], false),
      volume,
      mode: sound["mode"] === "all" ? "all" : "listed",
      defaultSound: defaultSound && defaultSound !== "none" && defaultSound !== "speak" ? defaultSound : "ding",
      speak: bool(sound["speak"], false),
    },
    accounts,
    keywords,
    pinSeconds,
    filters: {
      platforms: Object.fromEntries(FEED_PLATFORMS.map((p) => [p, bool(platforms[p], true)])) as Record<
        FeedPlatform,
        boolean
      >,
      kinds: Object.fromEntries(KIND_KEYS.map((k) => [k, bool(kinds[k], true)])) as Record<KindKey, boolean>,
      hidden: Array.isArray(filters["hidden"])
        ? [...new Set(filters["hidden"].filter((h): h is string => typeof h === "string").map(normalizeHandle))].filter(
            (h) => h !== "",
          )
        : [],
    },
  };
}

export function loadPrefs(): FeedPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? normalizePrefs(JSON.parse(raw)) : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(prefs: FeedPrefs): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* best effort */
  }
}

// ---- reading an item ----

/** The account a row is about: the author of a post, the tracked account of a notice. */
export function handleOf(item: FeedItem): string {
  return item.type === "post" ? item.authorHandle : item.author.handle;
}

export function nameOf(item: FeedItem): string {
  return item.type === "post" ? item.authorName : item.author.name;
}

export function platformOf(item: FeedItem): FeedPlatform {
  return item.type === "post" ? (isFeedPlatform(item.platform) ? item.platform : "other") : "x";
}

/** Which toggle a row answers to; null for an original post, which is always shown. */
export function kindKeyOf(item: FeedItem): KindKey | null {
  if (item.type === "post") {
    if (item.kind === "reply") return "replies";
    if (item.kind === "retweet") return "reposts";
    if (item.kind === "quote") return "quotes";
    return null;
  }
  if (item.type === "deleted") return "deleted";
  if (item.type === "follow" || item.type === "unfollow") return "follows";
  return "profile";
}

function textOf(item: FeedItem): string {
  if (item.type === "post") return item.text;
  return [item.text, item.post?.text ?? "", item.target ? `@${item.target.handle} ${item.target.name}` : ""].join(" ");
}

// ---- keywords ----

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whether the text says the word: on its own for `exact`, anywhere for `contains`; case does not matter. */
export function matchKeyword(text: string, keyword: Pick<KeywordPref, "word" | "match">): boolean {
  const word = keyword.word.trim();
  if (!word) return false;
  if (keyword.match === "contains") return text.toLowerCase().includes(word.toLowerCase());
  return new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRegExp(word)}(?=$|[^\\p{L}\\p{N}_])`, "iu").test(text);
}

/** The keywords the item says, in the order they are listed. */
export function keywordsIn(item: FeedItem, prefs: FeedPrefs): KeywordPref[] {
  const text = textOf(item);
  return prefs.keywords.filter((k) => matchKeyword(text, k));
}

// ---- filters ----

export function isHidden(item: FeedItem, prefs: FeedPrefs): boolean {
  return prefs.filters.hidden.includes(handleOf(item));
}

/** Whether the row passes the platform and kind toggles, the hidden list, and the search box. */
export function passesFilters(item: FeedItem, prefs: FeedPrefs, search = ""): boolean {
  if (!prefs.filters.platforms[platformOf(item)]) return false;
  const kind = kindKeyOf(item);
  if (kind && !prefs.filters.kinds[kind]) return false;
  if (isHidden(item, prefs)) return false;
  const q = search.trim().toLowerCase();
  if (!q) return true;
  const hay = `${textOf(item)} ${handleOf(item)} ${nameOf(item)}`.toLowerCase();
  return hay.includes(q);
}

export function applyFilters(items: readonly FeedItem[], prefs: FeedPrefs, search = ""): FeedItem[] {
  return items.filter((i) => passesFilters(i, prefs, search));
}

/** Whether any toggle is off or any account hidden, for the filter button's badge. */
export function filtersActive(prefs: FeedPrefs): number {
  return (
    Object.values(prefs.filters.platforms).filter((on) => !on).length +
    Object.values(prefs.filters.kinds).filter((on) => !on).length +
    prefs.filters.hidden.length
  );
}

// ---- alerts and highlights ----

export interface Alert {
  sound: SoundId | "speak";
  reason: "account" | "keyword" | "default";
  /** The keyword that fired, for a keyword alert. */
  word: string | null;
}

/** Resolves a choice against the defaults; null when the choice is silence. */
function resolveSound(choice: SoundChoice, prefs: FeedPrefs): SoundId | "speak" | null {
  if (choice === "none") return null;
  if (choice === "speak") return "speak";
  if (choice) return choice;
  return prefs.sound.speak ? "speak" : prefs.sound.defaultSound;
}

/**
 * What should sound for an item that just arrived: the account's own choice first, then the first keyword it
 * says, then the default when every post sounds. History never sounds, nor does a row the filters hide.
 */
export function alertFor(item: FeedItem, prefs: FeedPrefs, search = ""): Alert | null {
  if (!prefs.sound.enabled) return null;
  if (item.type === "post" && item.backlog) return null;
  if (!passesFilters(item, prefs, search)) return null;
  const account = prefs.accounts[handleOf(item)];
  if (account) {
    const sound = resolveSound(account.sound, prefs);
    return sound ? { sound, reason: "account", word: null } : null;
  }
  const keyword = keywordsIn(item, prefs)[0];
  if (keyword) {
    const sound = resolveSound(keyword.sound, prefs);
    return sound ? { sound, reason: "keyword", word: keyword.word } : null;
  }
  if (prefs.sound.mode === "all") {
    return { sound: prefs.sound.speak ? "speak" : prefs.sound.defaultSound, reason: "default", word: null };
  }
  return null;
}

/** What to say for an alert: who did what, or which word came up. */
export function alertSpeech(item: FeedItem, alert: Alert): string {
  const who = nameOf(item);
  if (alert.reason === "keyword" && alert.word) return `${who} mentioned ${alert.word}`;
  if (item.type === "post") return `${who} posted`;
  if (item.type === "follow" || item.type === "unfollow")
    return `${who} ${item.type === "follow" ? "followed" : "unfollowed"} ${item.target?.name ?? "someone"}`;
  if (item.type === "deleted") return `${who} deleted a post`;
  return `${who} ${item.text}`;
}

/** The row's color: the account's, else the first matching keyword's. */
export function highlightFor(item: FeedItem, prefs: FeedPrefs): HighlightColor | null {
  const account = prefs.accounts[handleOf(item)];
  if (account?.color) return account.color;
  for (const k of keywordsIn(item, prefs)) if (k.color) return k.color;
  return null;
}

// ---- pins ----

/** When a pinned account's row leaves the top, in ms; null when the row is not pinned. */
export function pinnedUntil(item: FeedItem, prefs: FeedPrefs): number | null {
  if (item.type === "post" && item.backlog) return null;
  if (!prefs.accounts[handleOf(item)]?.pin) return null;
  const received = Date.parse(item.receivedAt);
  return Number.isFinite(received) ? received + prefs.pinSeconds * 1000 : null;
}

/** The rows still pinned at `now`, newest first, and the rest as they came. */
export function splitPinned(
  items: readonly FeedItem[],
  prefs: FeedPrefs,
  now: number,
): { pinned: FeedItem[]; rest: FeedItem[] } {
  const pinned: FeedItem[] = [];
  const rest: FeedItem[] = [];
  for (const item of items) {
    const until = pinnedUntil(item, prefs);
    if (until !== null && until > now) pinned.push(item);
    else rest.push(item);
  }
  return { pinned, rest };
}

/** A post row's bot verdict is merged from the registry record by id; this is the shape the merge produces. */
export type PostWithVerdict = FeedPost;
