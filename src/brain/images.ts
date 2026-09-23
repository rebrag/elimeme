import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import OpenAI, { toFile } from "openai";
import { imageCallCost, type ImageTokens } from "../config/pricing.js";
import { live, type Live } from "../config/settings.js";
import type { SpendPurpose, SpendTag } from "../dashboard/types.js";
import type { Logger } from "../logger.js";
import { NO_SPEND, type SpendSink } from "../store/spend.js";

export type ImageSource = "tweet" | "generated" | "remixed" | "cached" | "fallback" | "reused";

export interface ImageBytes {
  bytes: Uint8Array;
  mime: string;
  filename: string;
  source: ImageSource;
}

export function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export function extensionFor(mime: string): "png" | "gif" | "webp" | "jpg" {
  return mime.includes("png") ? "png" : mime.includes("gif") ? "gif" : mime.includes("webp") ? "webp" : "jpg";
}

export async function saveImage(path: string, bytes: Uint8Array): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, bytes);
}

const STYLE =
  "Playful internet meme style, exaggerated and funny, centered subject, simple clean background, high contrast, " +
  "no text, no letters, no watermark.";

/** Pre-generated rule image: a generic picture of the rule's keyword. */
export function imagePrompt(keyword: string, pairName: string): string {
  return `A bold, vibrant, square memecoin logo illustration of ${keyword}. ${STYLE} Subtle nod to ${pairName}.`;
}

function sentence(s: string): string {
  const t = s.trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/** Fresh per-tweet image drawn from the coin idea's scene. */
export function scenePrompt(scene: string, pairName: string): string {
  return `A bold, vibrant, square memecoin logo illustration. ${sentence(scene)} ${STYLE} Subtle nod to ${pairName}.`;
}

/** Fresh per-tweet image redrawn from the tweet's own picture. */
export function remixPrompt(scene: string, pairName: string): string {
  return (
    `Turn this picture into a bold, vibrant, square memecoin logo. Keep its recognizable subject but redraw it as an ` +
    `exaggerated, funny internet-meme cartoon. ${sentence(scene)} ${STYLE} Subtle nod to ${pairName}.`
  );
}

export class ImageService {
  private readonly openai: OpenAI | undefined;

  constructor(
    private readonly cacheDir: string,
    private readonly log: Logger,
    apiKey?: string,
    /** A plain model id, or a thunk that reads the current setting. */
    private readonly model: Live<string> = "gpt-image-1",
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly spend: SpendSink = NO_SPEND,
  ) {
    this.openai = apiKey ? new OpenAI({ apiKey, maxRetries: 0 }) : undefined;
  }

  get canGenerate(): boolean {
    return this.openai !== undefined;
  }

  cachePath(keyword: string): string {
    return join(this.cacheDir, "images", `${slug(keyword)}.png`);
  }

  /** Per-tweet pictures are kept for the record but never looked up again. */
  generatedPath(tweetId: string): string {
    return join(this.cacheDir, "images", "generated", `${slug(tweetId)}.png`);
  }

  async cached(keyword: string): Promise<ImageBytes | undefined> {
    try {
      const bytes = await readFile(this.cachePath(keyword));
      return { bytes, mime: "image/png", filename: `${slug(keyword)}.png`, source: "cached" };
    } catch {
      return undefined;
    }
  }

  async download(url: string, timeoutMs = 5000): Promise<ImageBytes> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`image download ${res.status}`);
      const mime = res.headers.get("content-type")?.split(";")[0] ?? "image/jpeg";
      const ext = extensionFor(mime);
      const bytes = new Uint8Array(await res.arrayBuffer());
      return { bytes, mime, filename: `tweet.${ext}`, source: "tweet" };
    } finally {
      clearTimeout(t);
    }
  }

  /** Generates and caches an image for the keyword. Throws if no OpenAI key or on timeout. */
  async generate(keyword: string, pairName: string, timeoutMs = 60_000, tag?: SpendTag): Promise<ImageBytes> {
    const bytes = await this.render(imagePrompt(keyword, pairName), timeoutMs, { keyword }, "picture-keyword", tag);
    await saveImage(this.cachePath(keyword), bytes);
    return { bytes, mime: "image/png", filename: `${slug(keyword)}.png`, source: "generated" };
  }

  /** A one-off picture for this tweet from the coin idea's scene. */
  async generateFresh(
    scene: string,
    pairName: string,
    tweetId: string,
    timeoutMs: number,
    tag?: SpendTag,
  ): Promise<ImageBytes> {
    const bytes = await this.render(scenePrompt(scene, pairName), timeoutMs, { tweetId }, "picture-fresh", tag);
    await saveImage(this.generatedPath(tweetId), bytes);
    return { bytes, mime: "image/png", filename: `${slug(tweetId)}.png`, source: "generated" };
  }

  /** A one-off picture for this tweet, redrawn from a reference picture (the tweet's or its parent's image). */
  async remix(
    scene: string,
    pairName: string,
    reference: ImageBytes,
    tweetId: string,
    timeoutMs: number,
    tag?: SpendTag,
  ): Promise<ImageBytes> {
    const openai = this.openai;
    if (!openai) throw new Error("OPENAI_API_KEY not set; cannot generate images");
    const started = Date.now();
    const image = await toFile(Buffer.from(reference.bytes), reference.filename, { type: reference.mime });
    const model = live(this.model);
    const res = await this.metered("picture-remix", model, tag, () =>
      openai.images.edit(
        { model, image, prompt: remixPrompt(scene, pairName), size: "1024x1024", n: 1, quality: "medium" },
        { timeout: timeoutMs },
      ),
    );
    const b64 = res.data?.[0]?.b64_json;
    if (!b64) throw new Error("image remix returned no data");
    const bytes = Buffer.from(b64, "base64");
    await saveImage(this.generatedPath(tweetId), bytes);
    this.log.info({ tweetId, ms: Date.now() - started, bytes: bytes.length }, "image remixed from reference");
    return { bytes, mime: "image/png", filename: `${slug(tweetId)}.png`, source: "remixed" };
  }

  async fromFile(path: string): Promise<ImageBytes> {
    const bytes = await readFile(path);
    const ext = path.split(".").pop()?.toLowerCase() ?? "png";
    const mime =
      ext === "jpg" || ext === "jpeg"
        ? "image/jpeg"
        : ext === "gif"
          ? "image/gif"
          : ext === "webp"
            ? "image/webp"
            : "image/png";
    return { bytes, mime, filename: `fallback.${ext}`, source: "fallback" };
  }

  private async render(
    prompt: string,
    timeoutMs: number,
    ctx: Record<string, string>,
    purpose: SpendPurpose,
    tag: SpendTag | undefined,
  ): Promise<Buffer> {
    const openai = this.openai;
    if (!openai) throw new Error("OPENAI_API_KEY not set; cannot generate images");
    const started = Date.now();
    const model = live(this.model);
    const res = await this.metered(purpose, model, tag, () =>
      openai.images.generate({ model, prompt, size: "1024x1024", n: 1, quality: "medium" }, { timeout: timeoutMs }),
    );
    const b64 = res.data?.[0]?.b64_json;
    if (!b64) throw new Error("image generation returned no data");
    const bytes = Buffer.from(b64, "base64");
    this.log.info({ ...ctx, ms: Date.now() - started, bytes: bytes.length }, "image generated");
    return bytes;
  }

  /**
   * Runs one picture call and books what it cost. A call that throws (a timeout included) is booked unpriced:
   * OpenAI may still finish and bill a picture the bot stopped waiting for, but it reports nothing back.
   */
  private async metered(
    purpose: SpendPurpose,
    model: string,
    tag: SpendTag | undefined,
    call: () => Promise<OpenAI.ImagesResponse>,
  ): Promise<OpenAI.ImagesResponse> {
    const started = Date.now();
    const base = { provider: "openai" as const, purpose, model, tag: tag ?? null };
    let res: OpenAI.ImagesResponse;
    try {
      res = await call();
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.spend.call({ ...base, ok: false, error, ms: Date.now() - started, tokens: null, usd: null, basis: null });
      throw err;
    }
    const usage = res.usage;
    const tokens: ImageTokens | null = usage
      ? {
          textIn: usage.input_tokens_details?.text_tokens ?? usage.input_tokens,
          imageIn: usage.input_tokens_details?.image_tokens ?? 0,
          output: usage.output_tokens,
        }
      : null;
    this.spend.call({
      ...base,
      ok: true,
      error: null,
      ms: Date.now() - started,
      tokens: tokens
        ? { input: tokens.textIn + tokens.imageIn, cacheWrite: 0, cacheRead: 0, output: tokens.output }
        : null,
      usd: imageCallCost(model, tokens),
      basis: tokens ? "tokens" : "per-image",
    });
    return res;
  }
}
