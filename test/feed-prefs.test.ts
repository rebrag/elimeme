import { describe, expect, it } from "vitest";
import type { FeedItem, FeedPost } from "../src/dashboard/types.js";
import {
  alertFor,
  alertSpeech,
  applyFilters,
  DEFAULT_PREFS,
  filtersActive,
  highlightFor,
  keywordsIn,
  kindKeyOf,
  matchKeyword,
  normalizePrefs,
  pinnedUntil,
  splitPinned,
  type FeedPrefs,
} from "../web/src/lib/feed-prefs.js";
import { followNotice, truthPost } from "./helpers/feed.js";

function post(id: string, over: Partial<FeedPost> = {}): FeedPost {
  return {
    ...truthPost,
    id,
    platform: "x",
    kind: "original",
    url: `https://x.com/alice/status/${id}`,
    authorHandle: "alice",
    authorName: "Alice",
    text: `post ${id}`,
    receivedAt: "2026-09-27T14:00:10.000Z",
    ...over,
  };
}

function prefs(over: Partial<FeedPrefs> = {}): FeedPrefs {
  return { ...DEFAULT_PREFS, ...over, sound: { ...DEFAULT_PREFS.sound, enabled: true, ...over.sound } };
}

describe("feed preferences", () => {
  it("loads what was stored, defaulting what is missing and dropping what is malformed", () => {
    expect(normalizePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(normalizePrefs("junk")).toEqual(DEFAULT_PREFS);
    const p = normalizePrefs({
      sound: { enabled: true, volume: 7, mode: "all", defaultSound: "chime", speak: "yes" },
      accounts: { "@ElonMusk": { sound: "coin", color: "blue", pin: true }, "": { sound: "beep" }, bad: 3 },
      keywords: [
        { word: " Deploy ", match: "exact", sound: "speak", color: "gold" },
        { word: "deploy" },
        { word: "" },
        "x",
      ],
      pinSeconds: 1,
      filters: { platforms: { truth: false, nope: false }, kinds: { replies: false }, hidden: ["@Bob", "bob", 4] },
    });
    expect(p.sound).toEqual({ enabled: true, volume: 1, mode: "all", defaultSound: "chime", speak: false });
    expect(p.accounts).toEqual({ elonmusk: { sound: "coin", color: "blue", pin: true } });
    expect(p.keywords).toEqual([{ word: "Deploy", match: "exact", sound: "speak", color: "gold" }]);
    expect(p.pinSeconds).toBe(5);
    expect(p.filters.platforms).toMatchObject({ x: true, truth: false, instagram: true });
    expect(p.filters.kinds).toMatchObject({ replies: false, reposts: true });
    expect(p.filters.hidden).toEqual(["bob"]);
    expect(filtersActive(p)).toBe(3);
  });

  it("matches keywords on their own or inside other words, whatever the case", () => {
    expect(matchKeyword("Justice for Peanut", { word: "peanut", match: "exact" })).toBe(true);
    expect(matchKeyword("Peanuts are great", { word: "peanut", match: "exact" })).toBe(false);
    expect(matchKeyword("Peanuts are great", { word: "peanut", match: "contains" })).toBe(true);
    expect(matchKeyword("$DOGE to the moon", { word: "doge", match: "exact" })).toBe(true);
    expect(matchKeyword("dogecoin", { word: "doge", match: "exact" })).toBe(false);
    expect(matchKeyword("anything", { word: "  ", match: "contains" })).toBe(false);
    const p = prefs({ keywords: [{ word: "coin", match: "contains", sound: null, color: "gold" }] });
    expect(keywordsIn(post("1", { text: "new COIN dropping" }), p).map((k) => k.word)).toEqual(["coin"]);
    expect(keywordsIn(followNotice, p)).toEqual([]);
    expect(keywordsIn({ ...followNotice, target: { ...followNotice.target!, name: "Coinbase" } }, p)).toHaveLength(1);
  });

  it("filters by platform, kind, hidden accounts and the search box", () => {
    const items: FeedItem[] = [
      post("1"),
      post("2", { kind: "reply" }),
      truthPost,
      followNotice,
      post("3", { authorHandle: "bob", authorName: "Bob", text: "a quiet post" }),
    ];
    expect(applyFilters(items, prefs()).map((i) => i.id)).toEqual(["1", "2", truthPost.id, followNotice.id, "3"]);
    const noTruth = prefs({
      filters: { ...DEFAULT_PREFS.filters, platforms: { ...DEFAULT_PREFS.filters.platforms, truth: false } },
    });
    expect(applyFilters(items, noTruth).map((i) => i.id)).not.toContain(truthPost.id);
    const noReplies = prefs({
      filters: { ...DEFAULT_PREFS.filters, kinds: { ...DEFAULT_PREFS.filters.kinds, replies: false, follows: false } },
    });
    expect(applyFilters(items, noReplies).map((i) => i.id)).toEqual(["1", truthPost.id, "3"]);
    const hidden = prefs({ filters: { ...DEFAULT_PREFS.filters, hidden: ["bob"] } });
    expect(applyFilters(items, hidden).map((i) => i.id)).not.toContain("3");
    expect(applyFilters(items, prefs(), "quiet").map((i) => i.id)).toEqual(["3"]);
    expect(applyFilters(items, prefs(), "SAMA").map((i) => i.id)).toEqual([followNotice.id]);
    expect(applyFilters(items, prefs(), "@bob").map((i) => i.id)).toEqual([]);
    expect(applyFilters(items, prefs(), "bob").map((i) => i.id)).toEqual(["3"]);
    expect(kindKeyOf(post("x", { kind: "retweet" }))).toBe("reposts");
    expect(kindKeyOf({ ...followNotice, type: "profile" })).toBe("profile");
    expect(kindKeyOf(truthPost)).toBeNull();
  });

  it("alerts for a listed account first, then a keyword, then everyone when asked; never for history", () => {
    const p = prefs({
      sound: { ...DEFAULT_PREFS.sound, enabled: true, mode: "listed", defaultSound: "ding" },
      accounts: {
        alice: { sound: "coin", color: "red", pin: false },
        mute: { sound: "none", color: null, pin: false },
        quiet: { sound: null, color: null, pin: false },
      },
      keywords: [
        { word: "deploy", match: "exact", sound: null, color: null },
        { word: "moon", match: "contains", sound: "buzz", color: "gold" },
      ],
    });
    expect(alertFor(post("1"), p)).toEqual({ sound: "coin", reason: "account", word: null });
    expect(alertFor(post("2", { authorHandle: "mute" }), p)).toBeNull();
    expect(alertFor(post("3", { authorHandle: "quiet" }), p)).toEqual({ sound: "ding", reason: "account", word: null });
    expect(alertFor(post("4", { authorHandle: "bob", text: "time to deploy" }), p)).toEqual({
      sound: "ding",
      reason: "keyword",
      word: "deploy",
    });
    expect(alertFor(post("5", { authorHandle: "bob", text: "mooning" }), p)).toEqual({
      sound: "buzz",
      reason: "keyword",
      word: "moon",
    });
    expect(alertFor(post("6", { authorHandle: "bob" }), p)).toBeNull();
    expect(alertFor(post("7", { authorHandle: "bob" }), { ...p, sound: { ...p.sound, mode: "all" } })).toEqual({
      sound: "ding",
      reason: "default",
      word: null,
    });
    expect(
      alertFor(post("8", { authorHandle: "bob" }), { ...p, sound: { ...p.sound, mode: "all", speak: true } }),
    ).toEqual({ sound: "speak", reason: "default", word: null });
    expect(alertFor(post("9", { backlog: true }), p)).toBeNull();
    expect(alertFor(post("10"), { ...p, sound: { ...p.sound, enabled: false } })).toBeNull();
    // A row the filters hide, or the search leaves out, never sounds.
    expect(alertFor(post("11"), { ...p, filters: { ...p.filters, hidden: ["alice"] } })).toBeNull();
    expect(alertFor(post("12"), p, "nothing like it")).toBeNull();
    expect(alertFor({ ...followNotice, author: { ...followNotice.author, handle: "alice" } }, p)).toEqual({
      sound: "coin",
      reason: "account",
      word: null,
    });
  });

  it("says who did what", () => {
    expect(alertSpeech(post("1"), { sound: "speak", reason: "account", word: null })).toBe("Alice posted");
    expect(alertSpeech(post("1"), { sound: "speak", reason: "keyword", word: "deploy" })).toBe(
      "Alice mentioned deploy",
    );
    expect(alertSpeech(followNotice, { sound: "speak", reason: "account", word: null })).toBe(
      "Elon Musk followed Sam Altman",
    );
    expect(alertSpeech({ ...followNotice, type: "deleted" }, { sound: "speak", reason: "default", word: null })).toBe(
      "Elon Musk deleted a post",
    );
  });

  it("colors a row by its account, else by the first keyword with a color", () => {
    const p = prefs({
      accounts: { alice: { sound: null, color: "red", pin: false } },
      keywords: [
        { word: "moon", match: "contains", sound: null, color: null },
        { word: "deploy", match: "contains", sound: null, color: "gold" },
      ],
    });
    expect(highlightFor(post("1", { text: "deploy" }), p)).toBe("red");
    expect(highlightFor(post("2", { authorHandle: "bob", text: "moon deploy" }), p)).toBe("gold");
    expect(highlightFor(post("3", { authorHandle: "bob", text: "moon" }), p)).toBeNull();
  });

  it("keeps a pinned account's live rows at the top until their time is up", () => {
    const p = prefs({ pinSeconds: 30, accounts: { alice: { sound: null, color: null, pin: true } } });
    const received = Date.parse("2026-09-27T14:00:10.000Z");
    expect(pinnedUntil(post("1"), p)).toBe(received + 30_000);
    expect(pinnedUntil(post("2", { backlog: true }), p)).toBeNull();
    expect(pinnedUntil(post("3", { authorHandle: "bob" }), p)).toBeNull();
    const items: FeedItem[] = [
      post("a", { authorHandle: "bob" }),
      post("b"),
      post("c", { receivedAt: "2026-09-27T13:00:00.000Z" }),
    ];
    expect(splitPinned(items, p, received + 10_000)).toEqual({ pinned: [items[1]], rest: [items[0], items[2]] });
    expect(splitPinned(items, p, received + 31_000)).toEqual({ pinned: [], rest: items });
  });
});
