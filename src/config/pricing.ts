/**
 * What a launch costs in API credits, estimated from list prices and the shape of the bot's calls.
 * Pure data and arithmetic with no Node imports, so the dashboard bundle uses the same numbers as the bot.
 *
 * Only two things spend credits: Claude (one naming call per judged tweet, plus one vision call when a rule needs
 * the tweet's picture classified) and the image model (one picture per launch in generate mode, or as a fallback).
 * The naming call is also the judge: it scores the idea, and a score below the bar ends the launch right there,
 * so a refused tweet spends the naming call and nothing else. gmgn.ai, long.xyz, IPFS uploads and the RPC are
 * free; gas is paid in ETH and shown elsewhere.
 */
import type { ImageMode, RulesConfig } from "./rules.js";
import type { ImageSource, ReuseMissPolicy } from "../dashboard/types.js";

/** List prices were checked on this date; the dashboard shows it next to every estimate. */
export const PRICING_AS_OF = "2026-09-19";

export interface TextPrice {
  inputPerMTok: number;
  outputPerMTok: number;
}

/** USD per million tokens, Anthropic first-party API rates. */
export const CLAUDE_PRICES: Record<string, TextPrice> = {
  "claude-fable-5-1": { inputPerMTok: 10, outputPerMTok: 50 },
  "claude-fable-5": { inputPerMTok: 10, outputPerMTok: 50 },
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
  note?: string;
}

export const IMAGE_PRICES: Record<string, ImagePrice> = {
  "gpt-image-1": { perImage: 0.042, note: "OpenAI retires gpt-image-1 on 2026-10-23" },
  "gpt-image-2": { perImage: 0.053 },
};

/**
 * Token counts of the bot's two Claude calls at low effort. The naming call was measured on 2026-09-20 over 48
 * calls on Sonnet 5 and Opus 5: about 3,330 tokens of cacheable prefix (the judge's system prompt plus the
 * structured-output schema) and about 330 tokens of tweet and company dossier, with 100 to 500 tokens of output
 * including the brief thinking, the joke and the logo scene (a refusal writes less). The vision call carries one
 * picture (about 1,400 tokens at 1024x1024) and is estimated.
 * The prefix is sent with a cache marker, so a tweet that arrives within five minutes of the last one reads it
 * at a tenth of the price (measured: about $0.004 on Sonnet 5 and $0.009 on Opus 5 per warm call); the figures
 * here assume no cache hit, which is the ceiling.
 */
export const CALL_TOKENS = {
  naming: { input: 3650, output: 250 },
  vision: { input: 1600, output: 150 },
} as const;

export function textCallCost(model: string, tokens: { input: number; output: number }): number | null {
  const price = CLAUDE_PRICES[model];
  if (!price) return null;
  return (tokens.input * price.inputPerMTok + tokens.output * price.outputPerMTok) / 1_000_000;
}

/** One coin-naming call, which is also the funny judgement: spent on every judged tweet, launched or refused. */
export function namingCost(claudeModel: string): number | null {
  return textCallCost(claudeModel, CALL_TOKENS.naming);
}

/** What a refused idea cost: the naming call alone, since the refusal comes before any picture or upload. */
export function refusalCost(claudeModel: string): number | null {
  return namingCost(claudeModel);
}

/** The credits a list of refusals spent, by the model each one names; null when any model has no price. */
export function refusalsCost(models: readonly string[]): number | null {
  let total = 0;
  for (const model of models) {
    const usd = refusalCost(model);
    if (usd === null) return null;
    total += usd;
  }
  return total;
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
  /** What a tweet the judge refuses costs: the naming call, spent before anything else happens. */
  perRefusal: number | null;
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
  settings: { claudeModel: string; imageModel: string; imageSource: ImageSource; reuseMissPolicy: ReuseMissPolicy },
  rules: RulesCostInput | null,
): LaunchEstimate {
  const naming = namingCost(settings.claudeModel);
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
    perRefusal: refusalCost(settings.claudeModel),
    vision,
    image,
    perLaunch: { low, high },
    perHourMax: high !== null && rules?.maxPerHour ? high * rules.maxPerHour : null,
    perDayMax: high !== null && rules?.maxPerDay ? high * rules.maxPerDay : null,
    unknown,
  };
}

/** One line for logs and the CLI: `≈ $0.005 to $0.010 per launch, ≈ $0.004 per refused idea, at most ≈ $2.00 a day`. */
export function describeEstimate(e: LaunchEstimate): string {
  const { low, high } = e.perLaunch;
  if (low === null || high === null) return `unknown (no price on file for ${e.unknown.join(", ")})`;
  const range = low === high ? `≈ ${formatCost(low)}` : `≈ ${formatCost(low)} to ${formatCost(high)}`;
  const refused = e.perRefusal !== null ? `, ≈ ${formatCost(e.perRefusal)} per refused idea` : "";
  const cap = e.perDayMax !== null ? `, at most ≈ ${formatCost(e.perDayMax)} a day at the caps` : "";
  return `${range} per launch${refused}${cap} (list prices as of ${e.asOf})`;
}

/** "$0.005", "$0.042", "$1.20"; "n/a" without a price. */
export function formatCost(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return "n/a";
  if (usd === 0) return "$0";
  if (usd < 0.1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}
