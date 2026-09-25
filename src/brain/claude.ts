import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { TweetEvent } from "../feed/types.js";
import type { Pair } from "../config/pairs.js";
import { claudeCallCost, type ClaudeTokens } from "../config/pricing.js";
import { live, type Live } from "../config/settings.js";
import type { PairOutcome, SpendPurpose, SpendTag } from "../dashboard/types.js";
import { normalizeTicker } from "../long/factory.js";
import { NO_SPEND, type SpendSink } from "../store/spend.js";
import type { ImageBytes } from "./images.js";
import { composeSystem, type NamerVersions, type Pairing } from "./namer-prompts.js";

export type { NamerVersions, Pairing } from "./namer-prompts.js";

/** long.xyz accepts up to 40 characters for a coin name. */
export const NAME_MAX_LEN = 40;
/** At most this many candidates are kept; the prompt asks for 3 or 4. */
export const MAX_CANDIDATES = 4;

// Limits are described to the model and clamped afterwards, never enforced by the schema: structured outputs drop
// length and array bounds and the SDK would fail the whole answer client-side over one character too many.
export const CandidateSchema = z.object({
  ticker: z.string().describe("Uppercase letters A-Z only, no digits or symbols; distinct from the other candidates"),
  name: z.string().describe("This candidate's coin name, 1-4 words and at most 40 characters"),
  imagePrompt: z
    .string()
    .describe(
      "One or two sentences describing this candidate's logo: a specific funny scene that shows what its ticker word means in this tweet. Visual only, no words in the image",
    ),
});
export type Candidate = z.infer<typeof CandidateSchema>;

export const CoinIdeaSchema = z.object({
  candidates: z
    .array(CandidateSchema)
    .describe("3 or 4 complete candidates, best first; the launch takes the first whose ticker is free"),
  keyword: z
    .string()
    .describe("Single concrete subject or concept of the tweet, a few words, suitable as an image prompt subject"),
});
/** The same, plus the pair the namer picked, for the `namer` pair source. */
export const PairedCoinIdeaSchema = CoinIdeaSchema.extend({
  pair: z
    .string()
    .describe(
      'The symbol of the chosen pair exactly as offered, or "none" when no offered company or asset is what the post is about',
    ),
});

/** What one naming call produced, after clean-up: at least one usable candidate, best first. */
export interface CoinIdea {
  candidates: [Candidate, ...Candidate[]];
  keyword: string;
}

/** The namer's answer: the idea and the pair it was named against. */
export interface NamedCoin {
  idea: CoinIdea;
  pair: Pair;
  /** The rule's pair, the namer's pick, or the fallback (it picked none, or something not offered). */
  pairOutcome: PairOutcome;
  /** What the namer wrote for the pair, for the log; null when the rule fixed it. */
  pick: string | null;
}

export const ImageCheckSchema = z.object({
  isAnimal: z.boolean().describe("True if the image prominently features a real or cartoon animal"),
  animal: z.string().nullable().describe("The animal's common name, or null"),
  isMeme: z
    .boolean()
    .describe(
      "True if the image is an internet meme: a joke image, image macro, captioned or reaction image, edited or photoshopped gag, cartoon, or AI-generated humour. False for plain photos, selfies, screenshots of text, charts, documents, news or event photos, and official portraits",
    ),
});
export type ImageCheck = z.infer<typeof ImageCheckSchema>;

export const NO_IMAGE: ImageCheck = { isAnimal: false, animal: null, isMeme: false };

/** What a naming call is told beyond the tweet and the pair. `tag` books its cost against that tweet. */
export interface NamingOptions {
  versions: NamerVersions;
  hint?: string | undefined;
  tag?: SpendTag | undefined;
}

export interface CoinNamer {
  coinIdea(tweet: TweetEvent, pairing: Pairing, opts: NamingOptions): Promise<NamedCoin>;
  inspectImage(image: ImageBytes, tag?: SpendTag): Promise<ImageCheck>;
}

/** The billed token counts in a Messages API usage block. */
export function claudeTokens(usage: Anthropic.Usage): ClaudeTokens {
  const written = usage.cache_creation_input_tokens ?? 0;
  const oneHour = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  return {
    input: usage.input_tokens,
    // Without the TTL breakdown every write is taken as the 5-minute kind, the only one the bot asks for.
    cacheWrite5m: usage.cache_creation?.ephemeral_5m_input_tokens ?? written - oneHour,
    cacheWrite1h: oneHour,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    output: usage.output_tokens,
  };
}

type ImageMediaType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";
const IMAGE_MEDIA_TYPES = new Set<string>(["image/jpeg", "image/png", "image/gif", "image/webp"]);

function mediaType(mime: string): ImageMediaType {
  return (IMAGE_MEDIA_TYPES.has(mime) ? mime : "image/jpeg") as ImageMediaType;
}

export function coinIdeaPrompt(tweet: TweetEvent, pairing: Pairing, hint?: string): string {
  const lines = [`Tweet by @${tweet.authorHandle} (${tweet.authorName}):`, `"""${tweet.text}"""`];
  if (tweet.mediaUrls.length > 0) lines.push(`The tweet has ${tweet.mediaUrls.length} image(s).`);
  const p = tweet.parent;
  if (p && (tweet.kind === "reply" || tweet.kind === "quote")) {
    const who = p.authorHandle ? `@${p.authorHandle} (${p.authorName})` : "another post";
    lines.push(tweet.kind === "reply" ? `In reply to ${who}:` : `Quoting ${who}:`);
    lines.push(p.text ? `"""${p.text}"""` : "(parent text unavailable)");
    if (p.mediaUrls.length > 0) lines.push(`The parent post has ${p.mediaUrls.length} image(s).`);
  }
  if (pairing.mode === "fixed") {
    lines.push(`Paired stock: ${pairing.pair.symbol} (${pairing.pair.name}).`);
  } else {
    lines.push(
      `Pair: choose it from the list in your instructions and answer with its symbol. If none fits, answer "none" and the coin pairs with the rule's pair, ${pairing.fallback.symbol} (${pairing.fallback.name}).`,
    );
  }
  if (hint) lines.push(`Rule theme hint: ${hint}.`);
  return lines.join("\n");
}

/** The namer's pick as a pair: "none", blank, or a symbol that was not offered all mean the fallback. */
export function resolveChosenPair(
  pick: string,
  choices: Pair[],
  fallback: Pair,
): { pair: Pair; pairOutcome: PairOutcome } {
  const symbol = pick.trim().replace(/^\$/, "").toUpperCase();
  if (symbol === "" || symbol === "NONE") return { pair: fallback, pairOutcome: "fallback" };
  const pair = choices.find((p) => p.symbol.toUpperCase() === symbol);
  return pair ? { pair, pairOutcome: "chosen" } : { pair: fallback, pairOutcome: "fallback" };
}

/**
 * Applies what the schema describes but does not enforce: candidates with an unusable or repeated ticker are
 * dropped, names are clamped, at most MAX_CANDIDATES are kept. Throws when no candidate survives, which is a
 * failed naming call rather than a launch under a broken ticker.
 */
export function tidyIdea(raw: z.infer<typeof CoinIdeaSchema>): CoinIdea {
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  for (const c of raw.candidates) {
    const ticker = normalizeTicker(c.ticker);
    const name = c.name.trim().slice(0, NAME_MAX_LEN).trim();
    const imagePrompt = c.imagePrompt.trim();
    if (!ticker || seen.has(ticker) || name.length === 0) continue;
    seen.add(ticker);
    candidates.push({ ticker, name, imagePrompt });
    if (candidates.length === MAX_CANDIDATES) break;
  }
  const [first, ...rest] = candidates;
  if (!first) throw new Error(`Claude returned no usable candidates: ${JSON.stringify(raw.candidates)}`);
  return { candidates: [first, ...rest], keyword: raw.keyword.trim() };
}

export class Brain implements CoinNamer {
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    /** A plain model id, or a thunk that reads the current setting. */
    private readonly model: Live<string> = "claude-opus-5",
    private readonly spend: SpendSink = NO_SPEND,
  ) {
    this.client = new Anthropic({ apiKey, maxRetries: 1, timeout: 20_000 });
  }

  async coinIdea(tweet: TweetEvent, pairing: Pairing, opts: NamingOptions): Promise<NamedCoin> {
    const system = composeSystem(opts.versions, pairing);
    const prompt = coinIdeaPrompt(tweet, pairing, opts.hint);
    if (pairing.mode === "fixed") {
      const out = await this.name(CoinIdeaSchema, system, prompt, opts.tag);
      return { idea: tidyIdea(out), pair: pairing.pair, pairOutcome: "rule", pick: null };
    }
    const { pair: pick, ...idea } = await this.name(PairedCoinIdeaSchema, system, prompt, opts.tag);
    const { pair, pairOutcome } = resolveChosenPair(pick, pairing.choices, pairing.fallback);
    return { idea: tidyIdea(idea), pair, pairOutcome, pick };
  }

  private async name<T extends z.ZodType>(
    schema: T,
    system: Anthropic.TextBlockParam[],
    prompt: string,
    tag: SpendTag | undefined,
  ): Promise<z.infer<T>> {
    const model = live(this.model);
    const res = await this.metered("naming", model, tag, () =>
      this.client.messages.parse({
        model,
        max_tokens: 1024,
        system,
        output_config: { effort: "low", format: zodOutputFormat(schema) },
        messages: [{ role: "user", content: prompt }],
      }),
    );
    if (res.stop_reason === "refusal") {
      throw new Error(`Claude refused coin naming: ${res.stop_details?.explanation ?? "no explanation"}`);
    }
    if (!res.parsed_output) throw new Error("Claude returned no parsable coin idea");
    return res.parsed_output;
  }

  /**
   * One vision call answers both questions the launcher asks: animal picture? internet meme?
   * The bytes are sent inline: the launcher has already downloaded the picture, and the API's own fetcher is
   * refused by some image hosts.
   */
  async inspectImage(image: ImageBytes, tag?: SpendTag): Promise<ImageCheck> {
    const model = live(this.model);
    const res = await this.metered("image-check", model, tag, () =>
      this.client.messages.parse({
        model,
        max_tokens: 256,
        output_config: { effort: "low", format: zodOutputFormat(ImageCheckSchema) },
        messages: [
          {
            role: "user",
            content: [
              {
                type: "image",
                source: {
                  type: "base64",
                  media_type: mediaType(image.mime),
                  data: Buffer.from(image.bytes).toString("base64"),
                },
              },
              {
                type: "text",
                text: "Classify this image: does it prominently feature an animal (real or cartoon), and is it an internet meme rather than a plain photo, screenshot, chart, or document? Answer with the structured object.",
              },
            ],
          },
        ],
      }),
    );
    if (res.stop_reason === "refusal" || !res.parsed_output) return NO_IMAGE;
    return res.parsed_output;
  }

  /** Runs one API call and books what it cost; a refusal is still a billed response, a thrown call is not priced. */
  private async metered<R extends { usage: Anthropic.Usage }>(
    purpose: SpendPurpose,
    model: string,
    tag: SpendTag | undefined,
    call: () => Promise<R>,
  ): Promise<R> {
    const started = Date.now();
    const base = { provider: "anthropic" as const, purpose, model, tag: tag ?? null };
    let res: R;
    try {
      res = await call();
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.spend.call({ ...base, ok: false, error, ms: Date.now() - started, tokens: null, usd: null, basis: null });
      throw err;
    }
    const t = claudeTokens(res.usage);
    this.spend.call({
      ...base,
      ok: true,
      error: null,
      ms: Date.now() - started,
      tokens: { input: t.input, cacheWrite: t.cacheWrite5m + t.cacheWrite1h, cacheRead: t.cacheRead, output: t.output },
      usd: claudeCallCost(model, t),
      basis: "tokens",
    });
    return res;
  }
}
