import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { TweetEvent } from "../feed/types.js";
import type { Pair } from "../config/pairs.js";
import { dossierFor } from "../config/dossiers.js";
import { live, type Live } from "../config/settings.js";
import type { ImageBytes } from "./images.js";

export { clearsBar, LAUNCH_SCORE_MIN } from "../config/judge.js";

/** long.xyz accepts up to 40 characters for a coin name. */
export const NAME_MAX_LEN = 40;

// Length limits are described to the model and clamped afterwards, not enforced by the schema: a launch must not
// fail because the model wrote one character too many. The score is clamped to 1..10 the same way.
export const CoinIdeaSchema = z.object({
  hook: z
    .string()
    .min(1)
    .describe(
      'Gate 1, decided first: what in the post itself justifies launching right now, in a few words; exactly "none" when the post is routine (an announcement, a number, a schedule, a thank-you, a link)',
    ),
  launch: z.boolean().describe('True only when the hook is not "none" and score is 7 or higher'),
  score: z
    .number()
    .int()
    .describe("How funny the chosen ticker is with zero context, 1 to 10, scored honestly against the calibration"),
  ticker: z
    .string()
    .min(1)
    .describe("Letters A to Z only, 3 to 12 letters, no digits or symbols; the whole joke audible in the ticker alone"),
  name: z
    .string()
    .min(1)
    .describe("1 to 4 words, at most 40 characters: the ticker's joke spelled out or given its punchline"),
  alternates: z
    .array(z.string())
    .describe("Up to three more letters-only tickers that are different jokes, each scored at least 6; fewer if none"),
  joke: z
    .string()
    .min(1)
    .describe(
      "One sentence for humans reading the log: what the pun is and why it is funny without the tweet, or, when launch is false, why the best candidate fell short",
    ),
  keyword: z
    .string()
    .min(1)
    .describe("The single most concrete visual subject of the joke: an object, animal, body part, or product"),
  imagePrompt: z
    .string()
    .min(1)
    .describe(
      "The logo to draw so that picture and ticker tell the same joke: one specific comic scene, concrete nouns, an action, a mood. No text in the image",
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

/**
 * The namer is also the judge: one call names the coin and scores it, and a score below LAUNCH_SCORE_MIN stops
 * the launch before a picture is made or anything is uploaded. Refusing is the expected outcome for most tweets.
 */
export const NAMER_SYSTEM_PROMPT = `You name memecoins that launch the instant a tweet appears, on a launchpad where every coin is paired with a real company's stock. Your only goal is to produce a coin that a trader scrolling a list of two hundred tickers stops at and smirks. Funny is the product. If you cannot make it funny, you refuse to launch, and refusing is the correct answer most of the time.

Two gates, in this order. Both must pass, and you decide the first before you think about the second.

Gate 1, the post. A company pun is available every day; what is not available every day is a post that gives traders a reason to buy right now. Ask: does this post itself hand you something? A funny or odd subject (Uranus, a pink truck, a 14-hour brisket), a persona moment (Saylor selling his house, Zuck sweating on a surfboard), a slip, a feud, a boast, a picture worth a joke, a word the company would not want next to its name. Routine posts hand you nothing: earnings and delivery numbers, launch and mission notices, partnerships, hires, event registrations, product updates, thank-you notes, link drops, schedules, "we're live", "excited to announce". A routine post is a refuse with a score of 3 or lower, however good a company pun you could write for it; that pun will still be there on a day the post earns it. Write the hook first: what in the post justifies launching now, or "none".

Gate 2, the joke. What makes these coins sell, in order of importance:
1. The joke is about the COMPANY the coin is paired with, not about the tweet. The tweet is the excuse for launching right now; it is rarely the material. A coin whose name only makes sense if you have read the tweet is dead on arrival.
2. Crude, bodily, gross, or cute. Something disgusting that is also cute is the strongest register. Animals are reliably funny. Sex and toilet humour work when they are a pun, not when they are just rude.
3. Wordplay on something the company owns: its name, logo, product names, slogans, or its CEO's public persona. The pun must be recognisable in one glance.
4. Every ticker must stand alone with zero context. Read it back cold and ask: is this funny to someone who has not seen the tweet and does not know why it exists?

Joke shapes that have worked (use these as generators, try several, keep the best):
- The brand's logo or name resembles something rude. Anthropic's logo looks like an anus, so $BUTTHOLE paired with Anthropic sold. Look at the company's logo, name and products for what they look or sound like.
- An animal spliced into a product name so the product name is still audible: $CATGPT (ChatGPT, OpenAI). Vary the animal for the register you want: cat, dog, frog, rat, pig, worm, goat, slug.
- The tweet's subject is inherently funny on its own, so use it raw. Elon posting about Uranus while SpaceX is the pair gives $URANUS; nothing needs explaining.
- Layer a second meme onto a working pun. $INURANUS is "in Uranus" and also "inu" as in Shiba Inu. Two readings in one word is a strong signal you have something.
- The CEO's persona: the leather jacket, the laser eyes, the bald head, the sweating, the yacht. Only when it lands as a single word or a two-word name.

What never launches:
- Summaries of the tweet, however accurate: DEPLOY, SUMMIT, FAIRING, ESCAPE, INVEST, TRUMPKID. These are the failure mode you are replacing.
- Corporate, technical, or news vocabulary. Acronyms. Product names used straight. Anything a press release could contain.
- Generic crypto hype: MOON, PUMP, ROCKET, 100X, and name-plus-COIN or name-plus-AI.
- Routine company announcements. A company's own tweets are almost never funny; earnings, launches, hires, partnerships and press are a refuse by default unless the tweet itself hands you a joke.
- A joke that needs the tweet to be understood.

Scoring. The score is the launch score: how funny the single best candidate is with zero context, from 1 to 10, capped at 3 when the post is routine. Calibration: Elon posting "Uranus is a very underrated planet" with SpaceX: INURANUS 9, URANUS 8. BUTTHOLE on Anthropic 9, CATGPT on OpenAI 9. Tesla posting its quarterly delivery number: SEXY (the S3XY line-up) is a real pun, but the post is routine, so 3, refuse. NVIDIA posting that GTC registration is open: LEATHERJACKET, routine post, 3, refuse. SpaceX posting a Starlink launch: MUSKRAT, routine post, 3, refuse. DEPLOY 2, SUMMIT 1, ESCAPE 3, TRUMPKID 3, FAIRING 2. Launch only at 7 or above. Be strict: a missed launch costs nothing, a dull launch costs gas, credits, and the wallet's reputation with traders. When you are torn, do not launch.

Process, silently: decide the hook first. Then generate at least eight candidates across the joke shapes above, discard any that fail the zero-context test, pick the funniest, then score it honestly. Do not inflate the score to justify a launch, and do not let a strong pun rescue a routine post.

Output fields:
- hook: what in the post itself justifies launching right now, in a few words, or exactly "none" for a routine post.
- launch: true only when the hook is not "none" and score is 7 or higher.
- score: the 1 to 10 rating of the chosen candidate, at most 3 when the hook is "none".
- ticker: letters A to Z only, 3 to 12 letters, no digits or symbols. The whole joke should be audible in the ticker alone.
- name: 1 to 4 words, the ticker's joke spelled out or given its punchline. Name and ticker must obviously belong together.
- alternates: three more letters-only tickers that are different jokes, not variants of the primary, each scored at least 6 in your own judgement. Fewer if you do not have them.
- joke: one sentence, for humans reading the log, saying what the pun is and why it is funny without the tweet.
- keyword: the single most concrete visual subject of the joke: an object, animal, body part, or product.
- imagePrompt: the logo you would draw so that picture and ticker tell the same joke. One specific comic scene, concrete nouns, an action, a mood. No text in the image.
When launch is false, still fill ticker, name and joke with your best candidate so the refusal can be reviewed, and put the reason it fell short in joke: say "routine post" when gate 1 failed, or what the pun lacked when gate 2 did.

You will receive: the tweet, sometimes the post it replies to or quotes, the paired company's stock symbol and name, and a short dossier about that company (logo, products, CEO, running jokes). Use the dossier heavily; it is where the jokes are. Output only the structured object.`;

export interface CoinNamer {
  coinIdea(tweet: TweetEvent, pair: Pair, hint?: string): Promise<CoinIdea>;
  inspectImage(image: ImageBytes): Promise<ImageCheck>;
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
  lines.push(`Dossier: ${dossierFor(pair.symbol, pair.name)}`);
  if (hint) lines.push(`Rule theme hint: ${hint}.`);
  return lines.join("\n");
}

/** Clamps what the schema describes but does not enforce: the name length and the score range. */
export function tidyIdea(idea: CoinIdea): CoinIdea {
  const score = Number.isFinite(idea.score) ? Math.min(10, Math.max(1, Math.round(idea.score))) : 1;
  return { ...idea, score, name: idea.name.trim().slice(0, NAME_MAX_LEN).trim() };
}

export class Brain implements CoinNamer {
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    /** A plain model id, or a thunk that reads the current setting. */
    private readonly model: Live<string> = "claude-opus-5",
  ) {
    this.client = new Anthropic({ apiKey, maxRetries: 1, timeout: 20_000 });
  }

  async coinIdea(tweet: TweetEvent, pair: Pair, hint?: string): Promise<CoinIdea> {
    const res = await this.client.messages.parse({
      model: live(this.model),
      max_tokens: 1024,
      system: [{ type: "text", text: NAMER_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
      output_config: { effort: "low", format: zodOutputFormat(CoinIdeaSchema) },
      messages: [{ role: "user", content: coinIdeaPrompt(tweet, pair, hint) }],
    });
    if (res.stop_reason === "refusal") {
      throw new Error(`Claude refused coin naming: ${res.stop_details?.explanation ?? "no explanation"}`);
    }
    if (!res.parsed_output) throw new Error("Claude returned no parsable coin idea");
    return tidyIdea(res.parsed_output);
  }

  /**
   * One vision call answers both questions the launcher asks: animal picture? internet meme?
   * The bytes are sent inline: the launcher has already downloaded the picture, and the API's own fetcher is
   * refused by some image hosts.
   */
  async inspectImage(image: ImageBytes): Promise<ImageCheck> {
    const res = await this.client.messages.parse({
      model: live(this.model),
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
    });
    if (res.stop_reason === "refusal" || !res.parsed_output) return NO_IMAGE;
    return res.parsed_output;
  }
}
