import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { getAddress } from "viem";
import { LAUNCH_SCORE_MIN } from "./judge.js";
import { loadPairs, pairChoices, type Pair } from "./pairs.js";
import { RULE_DEFAULTS } from "./rules-defaults.js";

const HandleSchema = z
  .string()
  .min(1)
  .transform((h) => h.replace(/^@/, "").trim().toLowerCase());

/** The `pair` value that leaves the choice to the namer. */
export const AUTO_PAIR = "auto";

const BaseRule = z.object({
  id: z.string().min(1).optional(),
  /** A pair symbol or address, or `auto`: the namer picks the pair the post is about (see `fallbackPair`). */
  pair: z.string().min(1),
  /** With `pair: auto`, the pair used when the namer finds no company in the post; the defaults' when unset. */
  fallbackPair: z.string().min(1).optional(),
  /** Theme used for image pre-generation and as a hint to the name/ticker extractor. */
  keyword: z.string().min(1).optional(),
  /** Path to a fallback image (png/jpg) used when generation is unavailable. */
  fallbackImage: z.string().min(1).optional(),
  cooldownMinutes: z.number().positive().optional(),
  ruleCooldownMinutes: z.number().nonnegative().optional(),
  includeReplies: z.boolean().optional(),
  includeRetweets: z.boolean().optional(),
  includeQuotes: z.boolean().optional(),
  description: z.string().optional(),
  /** Only fire when the tweet carries at least one image. */
  requireImage: z.boolean().optional(),
  /** Only fire when the tweet text has at least this many words (URLs and @mentions do not count). */
  minWords: z.number().int().nonnegative().optional(),
  /** Only fire when the tweet's image is judged to be a meme (implies requireImage; costs one vision call). */
  requireMeme: z.boolean().optional(),
  /**
   * The funny score (1 to 10) an idea needs before this rule launches it; LAUNCH_SCORE_MIN when unset. 0 launches
   * every match the judge names (the score is still recorded), for an author whose audience buys on the name.
   */
  minScore: z.number().int().min(0).max(10).optional(),
  /**
   * Where the coin image comes from:
   *   cached   (default) the pre-generated picture for `keyword`; a tweet photo of an animal wins if present.
   *   generate a fresh gpt-image picture for this tweet, redrawn from the tweet's (or parent post's) own picture
   *            when there is one, else drawn from the coin idea. Never reuses the cache.
   *   tweet    the tweet's own image, as posted (implies requireImage).
   *   reuse    the logo of an existing gmgn.ai coin with the same name (the one with the highest all-time-high
   *            market cap above REUSE_MIN_ATH_MCAP), then the same fallbacks as cached.
   */
  image: z.enum(["cached", "generate", "tweet", "reuse"]).optional(),
});

export type ImageMode = "cached" | "generate" | "tweet" | "reuse";

const AccountRule = BaseRule.extend({
  type: z.literal("account"),
  handle: HandleSchema,
});

const KeywordRule = BaseRule.extend({
  type: z.literal("keyword"),
  pattern: z.string().min(1),
  handles: z.array(HandleSchema).optional(),
});

const DefaultsSchema = z.object({
  cooldownMinutes: z.number().positive().default(RULE_DEFAULTS.cooldownMinutes),
  ruleCooldownMinutes: z.number().nonnegative().default(RULE_DEFAULTS.ruleCooldownMinutes),
  includeReplies: z.boolean().default(false),
  includeRetweets: z.boolean().default(false),
  includeQuotes: z.boolean().default(false),
  description: z.string().default("Launched the moment @{handle} tweeted. {tweetUrl}"),
  maxPerHour: z.number().int().positive().optional(),
  maxPerDay: z.number().int().positive().optional(),
  /** The pair `pair: auto` rules fall back to when the namer finds no company in the post. */
  fallbackPair: z.string().min(1).optional(),
});

export const RulesFileSchema = z.object({
  defaults: DefaultsSchema.optional(),
  rules: z.array(z.discriminatedUnion("type", [AccountRule, KeywordRule])).min(1),
});

export type RulesDefaults = z.infer<typeof DefaultsSchema>;
/** The file as written, before defaults and pair resolution. */
export type RulesFileInput = z.input<typeof RulesFileSchema>;

export interface ResolvedRule {
  id: string;
  type: "account" | "keyword";
  handle?: string | undefined;
  handles?: string[] | undefined;
  pattern?: RegExp | undefined;
  /** The pair the rule launches against; with `autoPair`, the fallback for when the namer picks none. */
  pair: Pair;
  /** The namer picks the pair the post is about from `pairChoices` (`pair: auto` in the file). */
  autoPair: boolean;
  /** What an auto rule may pick from; empty on a rule with a fixed pair. */
  pairChoices: Pair[];
  keyword: string | undefined;
  fallbackImage: string | undefined;
  cooldownMinutes: number;
  ruleCooldownMinutes: number;
  includeReplies: boolean;
  includeRetweets: boolean;
  includeQuotes: boolean;
  description: string;
  requireImage: boolean;
  requireMeme: boolean;
  minWords: number;
  /** The funny score a launch needs under this rule; 0 means the judge never refuses it. */
  minScore: number;
  image: ImageMode;
}

export interface RulesConfig {
  defaults: RulesDefaults;
  rules: ResolvedRule[];
}

export function resolveRules(raw: unknown, pairs: Pair[]): RulesConfig {
  const file = RulesFileSchema.parse(raw);
  const parsed = { defaults: DefaultsSchema.parse(file.defaults ?? {}), rules: file.rules };
  const bySymbol = new Map(pairs.map((p) => [p.symbol.toUpperCase(), p]));
  const byAddress = new Map(pairs.map((p) => [p.address.toLowerCase(), p]));
  const choices = pairChoices(pairs);
  const ids = new Set<string>();

  const lookup = (i: number, what: string, ref: string): Pair => {
    const pair = ref.startsWith("0x") ? byAddress.get(ref.toLowerCase()) : bySymbol.get(ref.toUpperCase());
    if (!pair) {
      throw new Error(`rule ${i}: unknown ${what} "${ref}". Known: ${[...bySymbol.keys()].join(", ")}`);
    }
    if (pair.available === false) {
      throw new Error(`rule ${i}: ${what} ${pair.symbol} is marked unavailable on long.xyz`);
    }
    getAddress(pair.address);
    return pair;
  };

  const rules = parsed.rules.map((r, i): ResolvedRule => {
    const autoPair = r.pair.toLowerCase() === AUTO_PAIR;
    let pair: Pair;
    if (autoPair) {
      const fallback = r.fallbackPair ?? parsed.defaults.fallbackPair;
      if (!fallback) {
        throw new Error(`rule ${i}: pair "auto" needs a fallbackPair, on the rule or in defaults`);
      }
      pair = lookup(i, "fallbackPair", fallback);
      if (choices.length === 0) throw new Error(`rule ${i}: pair "auto" has no pairs to choose from`);
    } else {
      if (r.fallbackPair !== undefined) {
        throw new Error(`rule ${i}: fallbackPair only applies with pair "auto"`);
      }
      pair = lookup(i, "pair", r.pair);
    }
    const tag = autoPair ? AUTO_PAIR : pair.symbol;
    const id = r.id ?? (r.type === "account" ? `account:${r.handle}:${tag}` : `keyword:${i}:${tag}`);
    if (ids.has(id)) throw new Error(`duplicate rule id "${id}"`);
    ids.add(id);
    const common = {
      id,
      pair,
      autoPair,
      pairChoices: autoPair ? choices : [],
      // An auto rule's keyword would steer the namer toward one company, so it has none unless the rule says.
      keyword: r.keyword ?? (r.type === "account" && !autoPair ? pair.name : undefined),
      fallbackImage: r.fallbackImage,
      cooldownMinutes: r.cooldownMinutes ?? parsed.defaults.cooldownMinutes,
      ruleCooldownMinutes: r.ruleCooldownMinutes ?? parsed.defaults.ruleCooldownMinutes,
      includeReplies: r.includeReplies ?? parsed.defaults.includeReplies,
      includeRetweets: r.includeRetweets ?? parsed.defaults.includeRetweets,
      includeQuotes: r.includeQuotes ?? parsed.defaults.includeQuotes,
      description: r.description ?? parsed.defaults.description,
      requireImage: (r.requireImage ?? false) || (r.requireMeme ?? false) || r.image === "tweet",
      requireMeme: r.requireMeme ?? false,
      minWords: r.minWords ?? 0,
      minScore: r.minScore ?? LAUNCH_SCORE_MIN,
      image: r.image ?? "cached",
    };
    if (r.type === "account") return { ...common, type: "account", handle: r.handle };
    let pattern: RegExp;
    try {
      pattern = new RegExp(r.pattern, "i");
    } catch (e) {
      throw new Error(`rule ${i}: invalid pattern "${r.pattern}": ${(e as Error).message}`, { cause: e });
    }
    return { ...common, type: "keyword", pattern, handles: r.handles };
  });

  return { defaults: parsed.defaults, rules };
}

export async function loadRules(file: string, pairsFile?: string): Promise<RulesConfig> {
  const [raw, pairs] = await Promise.all([readFile(file, "utf8"), loadPairs(pairsFile)]);
  return resolveRules(parseYaml(raw), pairs);
}
