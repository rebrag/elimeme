/**
 * What a launch costs in API credits, estimated from list prices and the shape of the bot's calls.
 * Pure data and arithmetic with no Node imports, so the dashboard bundle uses the same numbers as the bot.
 *
 * Only two things spend credits: Claude (one naming call per launch, plus one vision call when a rule needs the
 * tweet's picture classified) and the image model (one picture per launch in generate mode, or as a fallback).
 * gmgn.ai, long.xyz, IPFS uploads and the RPC are free; gas is paid in ETH and shown elsewhere.
 */
import type { ImageMode, RulesConfig } from "./rules.js";
import type { ImageSource, PairSource, ReuseMissPolicy, TickerSource } from "../dashboard/types.js";

/** List prices were checked on this date; the dashboard shows it next to every estimate. */
export const PRICING_AS_OF = "2026-09-23";

export interface TextPrice {
  inputPerMTok: number;
  outputPerMTok: number;
  /** Cache reads, where a model has its own rate; otherwise a tenth of the input price. */
  cacheReadPerMTok?: number;
}

/** Prompt-cache writes cost more than plain input: 1.25x for the 5-minute TTL, 2x for the 1-hour one. */
const CACHE_WRITE_5M = 1.25;
const CACHE_WRITE_1H = 2;
const CACHE_READ = 0.1;

/** USD per million tokens, Anthropic first-party API rates. */
export const CLAUDE_PRICES: Record<string, TextPrice> = {
  "claude-fable-5-1": { inputPerMTok: 10, outputPerMTok: 50, cacheReadPerMTok: 0.25 },
  "claude-fable-5": { inputPerMTok: 10, outputPerMTok: 50 },
  "claude-opus-5-5": { inputPerMTok: 4, outputPerMTok: 20, cacheReadPerMTok: 0.2 },
  "claude-opus-5": { inputPerMTok: 5, outputPerMTok: 25 },
  "claude-opus-4-8": { inputPerMTok: 5, outputPerMTok: 25 },
  "claude-opus-4-7": { inputPerMTok: 5, outputPerMTok: 25 },
  "claude-opus-4-6": { inputPerMTok: 5, outputPerMTok: 25 },
  "claude-sonnet-5": { inputPerMTok: 2, outputPerMTok: 10 },
  "claude-sonnet-4-6": { inputPerMTok: 3, outputPerMTok: 15 },
  "claude-haiku-4-5": { inputPerMTok: 1, outputPerMTok: 5 },
};

export interface ImagePrice {
  /** USD for one 1024x1024 picture at the quality the bot asks for (medium); an edit costs about the same. */
  perImage: number;
  /** USD per million tokens, for pricing a call from the usage OpenAI reports. */
  textInPerMTok: number;
  imageInPerMTok: number;
  outputPerMTok: number;
  note?: string;
}

export const IMAGE_PRICES: Record<string, ImagePrice> = {
  "gpt-image-1": {
    perImage: 0.042,
    textInPerMTok: 5,
    imageInPerMTok: 10,
    outputPerMTok: 40,
    note: "OpenAI retires gpt-image-1 on 2026-10-23",
  },
  "gpt-image-2": { perImage: 0.053, textInPerMTok: 5, imageInPerMTok: 8, outputPerMTok: 30 },
};

/** Tokens one Claude call used, as the API bills them. `input` excludes the cached parts. */
export interface ClaudeTokens {
  input: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
  output: number;
}

/** What one Claude call cost, from the usage the API returned; null for a model with no price on file. */
export function claudeCallCost(model: string, t: ClaudeTokens): number | null {
  const price = CLAUDE_PRICES[model];
  if (!price) return null;
  const inRate = price.inputPerMTok;
  const readRate = price.cacheReadPerMTok ?? inRate * CACHE_READ;
  return (
    (t.input * inRate +
      t.cacheWrite5m * inRate * CACHE_WRITE_5M +
      t.cacheWrite1h * inRate * CACHE_WRITE_1H +
      t.cacheRead * readRate +
      t.output * price.outputPerMTok) /
    1_000_000
  );
}

/** Tokens one picture call used, as OpenAI reports them. */
export interface ImageTokens {
  textIn: number;
  imageIn: number;
  output: number;
}

/**
 * What one picture call cost: its tokens at the model's rates when OpenAI reported usage, else the per-picture list
 * price. null for a model with no price on file.
 */
export function imageCallCost(model: string, t: ImageTokens | null): number | null {
  const price = IMAGE_PRICES[model];
  if (!price) return null;
  if (!t) return price.perImage;
  return (
    (t.textIn * price.textInPerMTok + t.imageIn * price.imageInPerMTok + t.output * price.outputPerMTok) / 1_000_000
  );
}

/**
 * Rough token counts of the bot's two Claude calls at low effort: the naming call carries the system prompt (its
 * size depends on the ticker version), the structured-output schema and the tweet, and answers with 3 or 4
 * candidates; the vision call carries one picture (about 1,400 tokens at 1024x1024). Output includes the model's
 * brief thinking.
 */
export const CALL_TOKENS = {
  naming: {
    punchline: { input: 1000, output: 450 },
    subject: { input: 900, output: 450 },
    company: { input: 1900, output: 600 },
  } satisfies Record<TickerSource, { input: number; output: number }>,
  /** Added to the naming input when Claude picks the pair: the list of pairs on offer. */
  pairList: 700,
  vision: { input: 1600, output: 150 },
} as const;

export function textCallCost(model: string, tokens: { input: number; output: number }): number | null {
  const price = CLAUDE_PRICES[model];
  if (!price) return null;
  return (tokens.input * price.inputPerMTok + tokens.output * price.outputPerMTok) / 1_000_000;
}

/** One coin-naming call under the given ticker version and pair source. */
export function namingCost(
  claudeModel: string,
  tickerSource: TickerSource = "punchline",
  pairSource: PairSource = "rule",
): number | null {
  const base = CALL_TOKENS.naming[tickerSource];
  const input = base.input + (pairSource === "namer" ? CALL_TOKENS.pairList : 0);
  return textCallCost(claudeModel, { input, output: base.output });
}

/** One picture classification (animal? meme?). */
export function visionCost(claudeModel: string): number | null {
  return textCallCost(claudeModel, CALL_TOKENS.vision);
}

/** One generated or edited picture. */
export function imageCost(imageModel: string): number | null {
  return IMAGE_PRICES[imageModel]?.perImage ?? null;
}

export interface CostFigure {
  /** null when the model has no price on file. */
  usd: number | null;
  why: string;
}

export interface ImageModeCost {
  /** What a launch normally spends on its picture. */
  typical: CostFigure;
  /** The most it can spend when the first choice is unavailable and the fallbacks run. */
  worst: CostFigure;
}

/** Picture spend for one image mode, after the global override. */
export function imageModeCost(mode: ImageMode, policy: ReuseMissPolicy, imageModel: string): ImageModeCost {
  const gen = imageCost(imageModel);
  const free = (why: string): CostFigure => ({ usd: 0, why });
  const generated = (why: string): CostFigure => ({ usd: gen, why });
  switch (mode) {
    case "generate":
      return { typical: generated("one fresh picture per launch"), worst: generated("one fresh picture per launch") };
    case "cached":
      return {
        typical: free("the pre-generated keyword picture"),
        worst: generated("generated once when a keyword has no cached picture"),
      };
    case "tweet":
      return {
        typical: free("the tweet's own picture"),
        worst: generated("a picture that fails to download falls back to cached, then generation"),
      };
    case "reuse":
      return policy === "skip"
        ? { typical: free("the gmgn.ai logo; gmgn is free"), worst: free("a miss skips the launch") }
        : {
            typical: free("the gmgn.ai logo; gmgn is free"),
            worst: generated("a miss falls back to cached, then generation"),
          };
  }
}

export interface RulesCostInput {
  /** Each rule's own image mode. */
  modes: ImageMode[];
  /** How many rules ask for a meme check (a vision call on every matching tweet, launched or not). */
  memeRules: number;
  maxPerHour?: number | undefined;
  maxPerDay?: number | undefined;
}

/** The cost inputs from a loaded rules file (what the bot and `npm run status` hold in memory). */
export function rulesCostFromConfig(rules: RulesConfig): RulesCostInput {
  return {
    modes: rules.rules.map((r) => r.image),
    memeRules: rules.rules.filter((r) => r.requireMeme).length,
    maxPerHour: rules.defaults.maxPerHour,
    maxPerDay: rules.defaults.maxPerDay,
  };
}

export interface LaunchEstimate {
  asOf: string;
  claudeModel: string;
  imageModel: string;
  naming: number | null;
  /** Per vision call; charged on cached-mode launches with a picture and on requireMeme rules. */
  vision: number | null;
  /** The image spend of the mode in force, or null when it varies per rule ("rules" source). */
  image: ImageModeCost | null;
  /** Naming plus the cheapest picture, and naming plus a vision call plus the dearest picture. */
  perLaunch: { low: number | null; high: number | null };
  /** `perLaunch.high` times the caps from rules.yaml; null without a cap or a price. */
  perHourMax: number | null;
  perDayMax: number | null;
  /** Models without a price on file. */
  unknown: string[];
}

function sum(parts: (number | null)[]): number | null {
  let total = 0;
  for (const p of parts) {
    if (p === null) return null;
    total += p;
  }
  return total;
}

export function estimateLaunch(
  settings: {
    claudeModel: string;
    imageModel: string;
    imageSource: ImageSource;
    reuseMissPolicy: ReuseMissPolicy;
    tickerSource?: TickerSource | undefined;
    pairSource?: PairSource | undefined;
  },
  rules: RulesCostInput | null,
): LaunchEstimate {
  const naming = namingCost(settings.claudeModel, settings.tickerSource, settings.pairSource);
  const vision = visionCost(settings.claudeModel);
  const unknown: string[] = [];
  if (naming === null) unknown.push(settings.claudeModel);

  let image: ImageModeCost | null = null;
  let lowImage: number | null;
  let highImage: number | null;
  if (settings.imageSource !== "rules") {
    image = imageModeCost(settings.imageSource, settings.reuseMissPolicy, settings.imageModel);
    lowImage = image.typical.usd;
    highImage = image.worst.usd;
  } else {
    const modes: ImageMode[] = rules && rules.modes.length > 0 ? rules.modes : ["cached"];
    const costs = modes.map((m) => imageModeCost(m, settings.reuseMissPolicy, settings.imageModel));
    lowImage = costs.reduce<number | null>(
      (acc, c) => (acc === null || c.typical.usd === null ? null : Math.min(acc, c.typical.usd)),
      0,
    );
    highImage = costs.reduce<number | null>(
      (acc, c) => (acc === null || c.worst.usd === null ? null : Math.max(acc, c.worst.usd)),
      0,
    );
  }
  const needsImagePrice =
    settings.imageSource === "generate" || settings.imageSource !== "reuse" || settings.reuseMissPolicy === "fallback";
  if (needsImagePrice && imageCost(settings.imageModel) === null) unknown.push(settings.imageModel);

  const low = sum([naming, lowImage]);
  const high = sum([naming, vision, highImage]);
  return {
    asOf: PRICING_AS_OF,
    claudeModel: settings.claudeModel,
    imageModel: settings.imageModel,
    naming,
    vision,
    image,
    perLaunch: { low, high },
    perHourMax: high !== null && rules?.maxPerHour ? high * rules.maxPerHour : null,
    perDayMax: high !== null && rules?.maxPerDay ? high * rules.maxPerDay : null,
    unknown,
  };
}

/** One line for logs and the CLI: `≈ $0.005 to $0.010 per launch, at most ≈ $2.00 a day`. */
export function describeEstimate(e: LaunchEstimate): string {
  const { low, high } = e.perLaunch;
  if (low === null || high === null) return `unknown (no price on file for ${e.unknown.join(", ")})`;
  const range = low === high ? `≈ ${formatCost(low)}` : `≈ ${formatCost(low)} to ${formatCost(high)}`;
  const cap = e.perDayMax !== null ? `, at most ≈ ${formatCost(e.perDayMax)} a day at the caps` : "";
  return `${range} per launch${cap} (list prices as of ${e.asOf})`;
}

/** "$0.005", "$0.042", "$1.20"; "n/a" without a price. */
export function formatCost(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return "n/a";
  if (usd === 0) return "$0";
  if (usd < 0.1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}
