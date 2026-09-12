import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { TweetEvent } from "../feed/types.js";
import type { Pair } from "../config/pairs.js";

export const CoinIdeaSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(40)
    .describe("Coin name, 1-4 words, taken from the most memorable word or phrase in the tweet"),
  ticker: z.string().min(1).max(15).describe("Primary ticker: 2-8 uppercase letters A-Z only, derived from the name"),
  alternates: z
    .array(z.string())
    .length(3)
    .describe("Three alternate tickers, uppercase letters only, each different from ticker"),
  keyword: z
    .string()
    .min(1)
    .max(40)
    .describe("Single concrete subject or concept of the tweet, suitable as an image prompt subject"),
  description: z.string().max(200).describe("One punchy sentence for the coin description, referencing the tweet"),
  confidence: z.number().min(0).max(1).describe("How clearly the tweet suggests a coin concept"),
});
export type CoinIdea = z.infer<typeof CoinIdeaSchema>;

export const AnimalCheckSchema = z.object({
  isAnimal: z.boolean().describe("True if the image prominently features a real or cartoon animal"),
  animal: z.string().nullable().describe("The animal's common name, or null"),
});
export type AnimalCheck = z.infer<typeof AnimalCheckSchema>;

const SYSTEM = `You name memecoins launched the instant a tweet appears. You receive one tweet and the stock the coin will be paired with.
Rules:
- The name must come from the tweet itself: its most striking word, phrase, joke, or subject. Never use the author's name unless the tweet is about them.
- Ticker: uppercase A-Z only, no digits or symbols, 2-8 letters, obviously related to the name. Alternates must also be letters only and distinct.
- keyword: the single most concrete visual subject in the tweet (an object, animal, place, product, or scene). If the tweet is abstract, pick the paired stock's product or mascot.
- Keep it fun and fast. Output only the structured object.`;

export interface CoinNamer {
  coinIdea(tweet: TweetEvent, pair: Pair, hint?: string): Promise<CoinIdea>;
  isAnimal(imageUrl: string): Promise<AnimalCheck>;
}

export class Brain implements CoinNamer {
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    private readonly model: string = "claude-opus-5",
  ) {
    this.client = new Anthropic({ apiKey, maxRetries: 1, timeout: 20_000 });
  }

  async coinIdea(tweet: TweetEvent, pair: Pair, hint?: string): Promise<CoinIdea> {
    const user = [
      `Tweet by @${tweet.authorHandle} (${tweet.authorName}):`,
      `"""${tweet.text}"""`,
      `Paired stock: ${pair.symbol} (${pair.name}).`,
      hint ? `Rule theme hint: ${hint}.` : "",
      tweet.mediaUrls.length > 0 ? `The tweet has ${tweet.mediaUrls.length} image(s).` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const res = await this.client.messages.parse({
      model: this.model,
      max_tokens: 1024,
      system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
      output_config: { effort: "low", format: zodOutputFormat(CoinIdeaSchema) },
      messages: [{ role: "user", content: user }],
    });
    if (res.stop_reason === "refusal") {
      throw new Error(`Claude refused coin naming: ${res.stop_details?.explanation ?? "no explanation"}`);
    }
    if (!res.parsed_output) throw new Error("Claude returned no parsable coin idea");
    return res.parsed_output;
  }

  async isAnimal(imageUrl: string): Promise<AnimalCheck> {
    const res = await this.client.messages.parse({
      model: this.model,
      max_tokens: 256,
      output_config: { effort: "low", format: zodOutputFormat(AnimalCheckSchema) },
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "url", url: imageUrl } },
            {
              type: "text",
              text: "Does this image prominently feature an animal (real or cartoon)? Answer with the structured object.",
            },
          ],
        },
      ],
    });
    if (res.stop_reason === "refusal" || !res.parsed_output) return { isAnimal: false, animal: null };
    return res.parsed_output;
  }
}
