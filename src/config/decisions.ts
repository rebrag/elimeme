/**
 * Every way the bot has decided a coin's pair, ticker, name and picture, as named versions the dashboard can switch
 * between. The prompt text behind the ticker and name versions lives in `src/brain/namer-prompts.ts`; this module
 * carries only ids and copy, so the web app can import it.
 *
 * A released version is never edited: a change in wording is a new id with a new `since`, so a launch record that
 * names a version keeps meaning what it meant. `test/namer-prompts.test.ts` snapshots the prompt text to hold that.
 */
import type { ImageSource, NameSource, PairSource, TickerSource } from "../dashboard/types.js";

export interface DecisionVersion<Id extends string> {
  id: Id;
  title: string;
  /** The day the behaviour first ran, ISO date. */
  since: string;
  /** The commit that introduced the behaviour, for `git show`. */
  commit: string;
  /** One line for the settings hint and the launch record's hover card. */
  summary: string;
}

export const PAIR_SOURCES = ["rule", "namer"] as const satisfies readonly PairSource[];
export const TICKER_SOURCES = ["punchline", "subject", "company"] as const satisfies readonly TickerSource[];
export const NAME_SOURCES = ["around-ticker", "phrase", "spelled-joke"] as const satisfies readonly NameSource[];
export const IMAGE_SOURCES = [
  "rules",
  "reuse",
  "cached",
  "generate",
  "tweet",
] as const satisfies readonly ImageSource[];

export const PAIR_VERSIONS: readonly DecisionVersion<PairSource>[] = [
  {
    id: "rule",
    title: "The rule's pair",
    since: "2026-09-12",
    commit: "c183c9b",
    summary: "The stock token named in the rule that matched the post.",
  },
  {
    id: "namer",
    title: "Claude picks the company",
    since: "2026-09-20",
    commit: "33c916b",
    summary:
      "Claude picks, from every available pair, the company or asset the post is about; the rule's pair is the fallback when nothing fits.",
  },
];

export const TICKER_VERSIONS: readonly DecisionVersion<TickerSource>[] = [
  {
    id: "punchline",
    title: "Punchline word",
    since: "2026-09-12",
    commit: "9c23110",
    summary: "The word that carries the post's point: its conclusion, slogan or coined term, as written.",
  },
  {
    id: "subject",
    title: "Striking subject",
    since: "2026-09-12",
    commit: "c183c9b",
    summary: "The post's most striking word, phrase, joke or subject, as a reader would remember it.",
  },
  {
    id: "company",
    title: "Company pun",
    since: "2026-09-20",
    commit: "8878baf",
    summary:
      "Wordplay on the paired company (its name, logo, products, CEO); the post is only the excuse to launch. No funniness gate.",
  },
];

export const NAME_VERSIONS: readonly DecisionVersion<NameSource>[] = [
  {
    id: "around-ticker",
    title: "Built around the ticker",
    since: "2026-09-12",
    commit: "9c23110",
    summary: "One to four words built around the ticker word, in the funniest, most memorable phrasing.",
  },
  {
    id: "phrase",
    title: "The post's phrase",
    since: "2026-09-12",
    commit: "c183c9b",
    summary: "The striking phrase from the post that contains the ticker word, as the author wrote it.",
  },
  {
    id: "spelled-joke",
    title: "The joke spelled out",
    since: "2026-09-20",
    commit: "8878baf",
    summary: "One to four words that spell the ticker's joke out or give it its punchline.",
  },
];

export const IMAGE_VERSIONS: readonly DecisionVersion<ImageSource>[] = [
  {
    id: "rules",
    title: "Per rule",
    since: "2026-09-12",
    commit: "c183c9b",
    summary: "Each rule's own image mode.",
  },
  {
    id: "reuse",
    title: "gmgn.ai logo",
    since: "2026-09-19",
    commit: "13ab3bc",
    summary: "Borrow the logo of the best existing gmgn.ai coin with the same name or a free ticker's word.",
  },
  {
    id: "cached",
    title: "Cached keyword picture",
    since: "2026-09-12",
    commit: "c183c9b",
    summary: "The pre-generated picture for the rule's keyword, or the tweet's own animal photo.",
  },
  {
    id: "generate",
    title: "Fresh picture",
    since: "2026-09-12",
    commit: "c183c9b",
    summary:
      "A gpt-image picture of the chosen candidate's logo scene, redrawn from the tweet's picture when it has one.",
  },
  {
    id: "tweet",
    title: "The tweet's picture",
    since: "2026-09-12",
    commit: "c183c9b",
    summary: "The tweet's own picture, as posted.",
  },
];

export const DECISION_DEFAULTS = {
  pair: "rule",
  ticker: "punchline",
  name: "around-ticker",
} as const satisfies { pair: PairSource; ticker: TickerSource; name: NameSource };

/** The settings keys the decisions block edits, in display order. */
export type DecisionKey = "pairSource" | "tickerSource" | "nameSource" | "imageSource";

export interface DecisionAxis {
  key: DecisionKey;
  label: string;
  versions: readonly DecisionVersion<string>[];
}

export const DECISION_AXES: readonly DecisionAxis[] = [
  { key: "pairSource", label: "Pair", versions: PAIR_VERSIONS },
  { key: "tickerSource", label: "Ticker", versions: TICKER_VERSIONS },
  { key: "nameSource", label: "Name", versions: NAME_VERSIONS },
  { key: "imageSource", label: "Image", versions: IMAGE_VERSIONS },
];

/** The catalogue entry for an id; throws on an unknown one, which only a stale settings file could produce. */
export function versionOf<Id extends string>(list: readonly DecisionVersion<Id>[], id: Id): DecisionVersion<Id> {
  const found = list.find((v) => v.id === id);
  if (!found) throw new Error(`unknown decision version "${id}"`);
  return found;
}
