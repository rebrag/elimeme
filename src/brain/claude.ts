import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { TweetEvent } from "../feed/types.js";
import type { Pair } from "../config/pairs.js";
import { claudeCallCost, type ClaudeTokens } from "../config/pricing.js";
import { live, type Live } from "../config/settings.js";
import type { SpendPurpose, SpendTag } from "../dashboard/types.js";
import { NO_SPEND, type SpendSink } from "../store/spend.js";
import type { ImageBytes } from "./images.js";

/** long.xyz accepts up to 40 characters for a coin name. */
export const NAME_MAX_LEN = 40;

// Length limits are described to the model and clamped afterwards, not enforced by the schema: a launch must not
// fail because the model wrote one character too many.
export const CoinIdeaSchema = z.object({
  name: z.string().min(1).describe("Coin name, 1-4 words and at most 40 characters, built around the ticker word"),
  ticker: z
    .string()
    .min(1)
    .describe(
      "Primary ticker: the single most important word or acronym of the tweet, as a reader would remember it, in 2-8 uppercase letters A-Z only",
    ),
  alternates: z
    .array(z.string())
    .describe("Three alternate tickers, uppercase letters only, each different from ticker"),
  keyword: z
    .string()
    .min(1)
    .describe("Single concrete subject or concept of the tweet, a few words, suitable as an image prompt subject"),
  imagePrompt: z
    .string()
    .min(1)
    .describe(
      "One or two sentences describing the coin's logo: a specific funny scene that shows what the ticker word means in this tweet. Visual only, no words in the image",
    ),
});
export type CoinIdea = z.infer<typeof CoinIdeaSchema>;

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

const SYSTEM = `You name memecoins launched the instant a tweet appears. You receive one tweet, sometimes the post it replies to or quotes, and the stock the coin will be paired with.
Rules:
- Ticker first. It is the word that carries the tweet's point: the conclusion, punchline, slogan, or coined term the author lands on. Never a greeting, an @mention, or a throwaway opener, and never the author's name unless the tweet is about them. Prefer acronyms and emphasized words the author leans on: a post that builds to "within the eco it's PVE" gets PVE (not WAIT from "wait king"); "Cybertruck now comes in pink" gets PINK. Take it from the tweet as written, uppercase A-Z only, no digits or symbols, 2-8 letters; abbreviate a longer word recognizably.
- Name: 1-4 words built around the ticker word, so name and ticker obviously match. Go for the punchline: the funniest, most memorable phrasing of it.
- A reply or quote is often thin on its own ("Yes", "🤣", "Concerning"). Read it together with the parent post: take the ticker from the joke the exchange makes, or from the parent post's subject with the reply as the twist.
- Alternates: three more letters-only tickers, distinct from the primary, each still tied to the tweet.
- keyword: the single most concrete visual subject (an object, animal, place, product, or scene). If the tweet is abstract, pick the paired stock's product or mascot.
- imagePrompt: the logo you would draw for this coin. One specific comic scene that shows what the ticker word means in this tweet, so the picture and the ticker belong together: concrete nouns, an action, a mood. No text in the image.
- Keep it fun and fast. Output only the structured object.`;

/** `tag` names the launch a call is made for, so its cost is booked against that tweet. */
export interface CoinNamer {
  coinIdea(tweet: TweetEvent, pair: Pair, hint?: string, tag?: SpendTag): Promise<CoinIdea>;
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

export function coinIdeaPrompt(tweet: TweetEvent, pair: Pair, hint?: string): string {
  const lines = [`Tweet by @${tweet.authorHandle} (${tweet.authorName}):`, `"""${tweet.text}"""`];
  if (tweet.mediaUrls.length > 0) lines.push(`The tweet has ${tweet.mediaUrls.length} image(s).`);
  const p = tweet.parent;
  if (p && (tweet.kind === "reply" || tweet.kind === "quote")) {
    const who = p.authorHandle ? `@${p.authorHandle} (${p.authorName})` : "another post";
    lines.push(tweet.kind === "reply" ? `In reply to ${who}:` : `Quoting ${who}:`);
    lines.push(p.text ? `"""${p.text}"""` : "(parent text unavailable)");
    if (p.mediaUrls.length > 0) lines.push(`The parent post has ${p.mediaUrls.length} image(s).`);
  }
  lines.push(`Paired stock: ${pair.symbol} (${pair.name}).`);
  if (hint) lines.push(`Rule theme hint: ${hint}.`);
  return lines.join("\n");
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

  async coinIdea(tweet: TweetEvent, pair: Pair, hint?: string, tag?: SpendTag): Promise<CoinIdea> {
    const model = live(this.model);
    const res = await this.metered("naming", model, tag, () =>
      this.client.messages.parse({
        model,
        max_tokens: 1024,
        system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
        output_config: { effort: "low", format: zodOutputFormat(CoinIdeaSchema) },
        messages: [{ role: "user", content: coinIdeaPrompt(tweet, pair, hint) }],
      }),
    );
    if (res.stop_reason === "refusal") {
      throw new Error(`Claude refused coin naming: ${res.stop_details?.explanation ?? "no explanation"}`);
    }
    if (!res.parsed_output) throw new Error("Claude returned no parsable coin idea");
    const idea = res.parsed_output;
    return { ...idea, name: idea.name.trim().slice(0, NAME_MAX_LEN).trim() };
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
