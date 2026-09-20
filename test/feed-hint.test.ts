import { describe, expect, it } from "vitest";
import type { InstanceView, RawRule } from "../src/dashboard/types.js";
import { feedHandles, ruleHandles, unseenOnFeed } from "../web/src/lib/feed.js";
import { record } from "./helpers/instance.js";

const feed = {
  connected: true,
  connectedAt: "now",
  lastEventAt: "now",
  lastTweetAt: null,
  handles: ["tesla", "nvidia"],
};

function bot(over: Partial<InstanceView> = {}): InstanceView {
  return { ...record({ feed }), stale: false, here: true, ...over };
}

const account = (handle: string): RawRule => ({ type: "account", handle, pair: "TSLA" });
const keyword = (handles?: string[]): RawRule => ({
  type: "keyword",
  pattern: "truck",
  pair: "TSLA",
  ...(handles ? { handles } : {}),
});

describe("feed hint", () => {
  it("only asks a bot that is running, connected and reporting", () => {
    expect(feedHandles(null)).toBeNull();
    expect(feedHandles(bot({ stale: true }))).toBeNull();
    expect(feedHandles(bot({ phase: "starting" }))).toBeNull();
    expect(feedHandles(bot({ phase: "stopping" }))).toBeNull();
    expect(feedHandles(bot({ feed: { ...feed, connected: false } }))).toBeNull();
    expect([...(feedHandles(bot()) ?? [])]).toEqual(["tesla", "nvidia"]);
  });

  it("cleans a rule's handles the way the matcher compares them", () => {
    expect(ruleHandles(account(" @Tesla "))).toEqual(["tesla"]);
    expect(ruleHandles(account(""))).toEqual([]);
    expect(ruleHandles(keyword())).toEqual([]);
    expect(ruleHandles(keyword(["@NVIDIA", "", "amd"]))).toEqual(["nvidia", "amd"]);
  });

  it("flags a rule none of whose handles has posted, never a keyword rule on every account", () => {
    const seen = feedHandles(bot());
    expect(unseenOnFeed(account("tesla"), seen)).toBe(false);
    expect(unseenOnFeed(account("Tesla"), seen)).toBe(false);
    expect(unseenOnFeed(account("amd"), seen)).toBe(true);
    // A blank handle in a rule being written is not a missing account.
    expect(unseenOnFeed(account(""), seen)).toBe(false);
    expect(unseenOnFeed(keyword(), seen)).toBe(false);
    expect(unseenOnFeed(keyword(["amd", "nvidia"]), seen)).toBe(false);
    expect(unseenOnFeed(keyword(["amd", "intel"]), seen)).toBe(true);
    // No bot to ask means no chip, however the rule looks.
    expect(unseenOnFeed(account("amd"), null)).toBe(false);
  });
});
