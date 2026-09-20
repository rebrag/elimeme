import type { InstanceView, RawRule } from "../../../src/dashboard/types.js";

/**
 * The authors a running, connected bot has seen on the feed since it started, or null when there is no such bot
 * to ask: a stopped, stale or disconnected bot says nothing about what j7tracker carries.
 */
export function feedHandles(here: InstanceView | null): ReadonlySet<string> | null {
  if (!here || here.stale || here.phase !== "running" || !here.feed.connected) return null;
  return new Set(here.feed.handles);
}

/** The handles a rule listens to, cleaned the way the matcher compares them; empty for a keyword rule on every account. */
export function ruleHandles(rule: RawRule): string[] {
  const list = rule.type === "account" ? [rule.handle] : rule.handles;
  return (list ?? []).map((h) => (h ?? "").trim().replace(/^@/, "").toLowerCase()).filter((h) => h !== "");
}

/**
 * Whether none of a rule's handles has posted on the feed since the bot started, so the rule cannot fire yet.
 * A keyword rule without handles listens to the whole feed and is never unseen.
 */
export function unseenOnFeed(rule: RawRule, seen: ReadonlySet<string> | null): boolean {
  if (!seen) return false;
  const handles = ruleHandles(rule);
  return handles.length > 0 && !handles.some((h) => seen.has(h));
}
