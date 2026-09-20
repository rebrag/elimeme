import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { getAddress } from "viem";
import { LAUNCH_SCORE_MIN } from "./judge.js";
import { loadPairs, type Pair } from "./pairs.js";
import { RULE_DEFAULTS } from "./rules-defaults.js";

const HandleSchema = z
  .string()
  .min(1)
  .transform((h) => h.replace(/^@/, "").trim().toLowerCase());

const BaseRule = z.object({
  id: z.string().min(1).optional(),
  pair: z.string().min(1),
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
  pair: Pair;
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
  const ids = new Set<string>();

  const rules = parsed.rules.map((r, i): ResolvedRule => {
    const pair = r.pair.startsWith("0x") ? byAddress.get(r.pair.toLowerCase()) : bySymbol.get(r.pair.toUpperCase());
    if (!pair) {
      throw new Error(`rule ${i}: unknown pair "${r.pair}". Known: ${[...bySymbol.keys()].join(", ")}`);
    }
    if (pair.available === false) {
      throw new Error(`rule ${i}: pair ${pair.symbol} is marked unavailable on long.xyz`);
    }
    getAddress(pair.address);
    const id = r.id ?? (r.type === "account" ? `account:${r.handle}:${pair.symbol}` : `keyword:${i}:${pair.symbol}`);
    if (ids.has(id)) throw new Error(`duplicate rule id "${id}"`);
    ids.add(id);
    const common = {
      id,
      pair,
      keyword: r.keyword ?? (r.type === "account" ? pair.name : undefined),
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
