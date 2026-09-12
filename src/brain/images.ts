import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import OpenAI from "openai";
import type { Logger } from "../logger.js";

export interface ImageBytes {
  bytes: Uint8Array;
  mime: string;
  filename: string;
  source: "tweet" | "generated" | "cached" | "fallback";
}

export function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export function imagePrompt(keyword: string, pairName: string): string {
  return (
    `A bold, vibrant, square memecoin logo illustration of ${keyword}. ` +
    `Playful internet meme style, centered subject, simple clean background, high contrast, ` +
    `no text, no letters, no watermark. Subtle nod to ${pairName}.`
  );
}

export class ImageService {
  private readonly openai: OpenAI | undefined;

  constructor(
    private readonly cacheDir: string,
    private readonly log: Logger,
    apiKey?: string,
    private readonly model: string = "gpt-image-1",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.openai = apiKey ? new OpenAI({ apiKey, maxRetries: 0 }) : undefined;
  }

  get canGenerate(): boolean {
    return this.openai !== undefined;
  }

  cachePath(keyword: string): string {
    return join(this.cacheDir, "images", `${slug(keyword)}.png`);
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
      const ext = mime.includes("png") ? "png" : mime.includes("gif") ? "gif" : mime.includes("webp") ? "webp" : "jpg";
      const bytes = new Uint8Array(await res.arrayBuffer());
      return { bytes, mime, filename: `tweet.${ext}`, source: "tweet" };
    } finally {
      clearTimeout(t);
    }
  }

  /** Generates and caches an image for the keyword. Throws if no OpenAI key or on timeout. */
  async generate(keyword: string, pairName: string, timeoutMs = 60_000): Promise<ImageBytes> {
    if (!this.openai) throw new Error("OPENAI_API_KEY not set; cannot generate images");
    const started = Date.now();
    const res = await this.openai.images.generate(
      { model: this.model, prompt: imagePrompt(keyword, pairName), size: "1024x1024", n: 1, quality: "medium" },
      { timeout: timeoutMs },
    );
    const b64 = res.data?.[0]?.b64_json;
    if (!b64) throw new Error("image generation returned no data");
    const bytes = Buffer.from(b64, "base64");
    await mkdir(join(this.cacheDir, "images"), { recursive: true });
    await writeFile(this.cachePath(keyword), bytes);
    this.log.info({ keyword, ms: Date.now() - started, bytes: bytes.length }, "image generated");
    return { bytes, mime: "image/png", filename: `${slug(keyword)}.png`, source: "generated" };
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
}
