import type { TweetEvent } from "../feed/types.js";
import type { ResolvedRule } from "../config/rules.js";

export interface Match {
  rule: ResolvedRule;
  /** For keyword rules, the matched text. */
  matchedText?: string | undefined;
}

function kindAllowed(rule: ResolvedRule, tweet: TweetEvent): boolean {
  switch (tweet.kind) {
    case "original":
      return true;
    case "reply":
      return rule.includeReplies;
    case "retweet":
      return rule.includeRetweets;
    case "quote":
      return rule.includeQuotes;
    case "external":
      return false;
  }
}

/**
 * Words in a tweet's text, ignoring links (media and quote links come through as t.co URLs) and @mentions
 * (the feed prefixes replies with the handles being answered). A lone emoji counts as one word.
 */
export function countWords(text: string): number {
  return text
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/(^|\s)@\w+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 0).length;
}

/** First matching rule wins; rule order in rules.yaml is priority. */
export function matchTweet(tweet: TweetEvent, rules: readonly ResolvedRule[]): Match | undefined {
  const handle = tweet.authorHandle.toLowerCase();
  for (const rule of rules) {
    if (!kindAllowed(rule, tweet)) continue;
    if (rule.requireImage && tweet.mediaUrls.length === 0) continue;
    if (rule.minWords > 0 && countWords(tweet.text) < rule.minWords) continue;
    if (rule.type === "account") {
      if (rule.handle === handle) return { rule };
      continue;
    }
    if (rule.handles && rule.handles.length > 0 && !rule.handles.includes(handle)) continue;
    const m = rule.pattern?.exec(tweet.text);
    if (m) return { rule, matchedText: m[0] };
  }
  return undefined;
}
