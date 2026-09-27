import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isAddress } from "viem";
import { browserFetch } from "../http.js";
import type { Logger } from "../logger.js";
import { BROWSER_USER_AGENT, LONG_APP_ORIGIN } from "../long/constants.js";

/**
 * Serves token logos to the dashboard page from the local disk instead of letting the browser fetch them from
 * storage.long.xyz directly.
 *
 * That host sits behind Cloudflare bot protection which, depending on how the request and the IP look at the time,
 * answers with a managed challenge (403). An `<img>` element cannot solve a challenge, so the logo simply fails.
 * From here the request is made with the Chrome-like TLS profile and the fetch-metadata headers a browser would send,
 * which Cloudflare lets through, and the result is kept on disk so each logo is fetched once.
 *
 * A logo that storage.long.xyz does not have is not a 404 either: its image resizer redirects to the same URL over
 * and over. Redirects are therefore never followed and any non-2xx is treated as "no image", remembered briefly so
 * the page's periodic refreshes do not re-ask. A coin launched minutes ago is in exactly that state until long.xyz has
 * resized its picture, so "no image" is held only for seconds and the page's retries reach upstream.
 */

/** A cached logo that is older than this is refetched on the next request; the stale copy is served if that fails. */
const FRESH_MS = 7 * 24 * 60 * 60 * 1000;
/** How long "long.xyz has no image" is remembered before asking again; short because a new coin gets one soon. */
const NO_IMAGE_MS = 30 * 1000;
/** How long a failed fetch (challenge, network error, bad response) is remembered before trying again. */
const FAILURE_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;
/** Logos are small; anything larger is not a logo. */
const MAX_BYTES = 8 * 1024 * 1024;

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "image/avif": "avif",
};
const MIME_BY_EXT = Object.fromEntries(Object.entries(EXT_BY_MIME).map(([mime, ext]) => [ext, mime]));

/** The dashboard URL that serves a token's logo through the proxy; what `TokenView.imageUrl` points at. */
export function tokenImagePath(address: string): string {
  return `/api/tokens/${address}/image`;
}

export interface TokenImage {
  bytes: Buffer;
  mime: string;
  /** Strong validator for the bytes, so the browser can revalidate with If-None-Match. */
  etag: string;
}

export class ImageError extends Error {
  constructor(
    message: string,
    readonly status: 502 | 504,
    readonly code: string,
  ) {
    super(message);
    this.name = "ImageError";
  }
}

export interface ImageProxyDeps {
  /** Logos live under `<cacheDir>/token-images`. */
  cacheDir: string;
  log: Logger;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

interface DiskEntry {
  image: TokenImage;
  /** File mtime; how old the copy is. */
  at: number;
}

export class TokenImageProxy {
  private readonly dir: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  /**
   * Upstream misses by token, with the URL that missed. Until long.xyz has indexed a new coin the source is a guess
   * (`<address>.png`), and a miss on the guess must not hold back the real URL (often `.webp`) once it is known.
   */
  private readonly misses = new Map<string, { at: number; source: string; error: ImageError | null }>();
  private readonly inflight = new Map<string, Promise<TokenImage | null>>();

  constructor(private readonly d: ImageProxyDeps) {
    this.dir = join(d.cacheDir, "token-images");
    this.fetchImpl = d.fetchImpl ?? browserFetch;
    this.now = d.now ?? Date.now;
  }

  /**
   * The logo for `address`, fetched from `source` on a cache miss. Resolves null when long.xyz has no image; throws
   * `ImageError` when the fetch failed and there is no stale copy to fall back on.
   */
  async get(address: string, source: string): Promise<TokenImage | null> {
    if (!isAddress(address)) return null;
    const key = address.toLowerCase();
    const cached = await this.readDisk(key);
    if (cached && this.now() - cached.at < FRESH_MS) return cached.image;

    const miss = this.misses.get(key);
    if (miss && miss.source === source && this.now() - miss.at < (miss.error ? FAILURE_MS : NO_IMAGE_MS)) {
      if (cached) return cached.image;
      if (miss.error) throw miss.error;
      return null;
    }

    let pending = this.inflight.get(key);
    if (!pending) {
      pending = this.refresh(key, source, cached).finally(() => this.inflight.delete(key));
      this.inflight.set(key, pending);
    }
    return pending;
  }

  private async refresh(key: string, source: string, stale: DiskEntry | undefined): Promise<TokenImage | null> {
    try {
      const fetched = await this.fetchUpstream(source);
      if (!fetched) {
        this.misses.set(key, { at: this.now(), source, error: null });
        if (stale) return stale.image;
        return null;
      }
      this.misses.delete(key);
      await this.writeDisk(key, fetched);
      return fetched;
    } catch (err) {
      const error =
        err instanceof ImageError
          ? err
          : new ImageError(`long.xyz image fetch failed: ${(err as Error).message}`, 502, "upstream");
      this.misses.set(key, { at: this.now(), source, error });
      this.d.log.warn({ token: key, source, err: error.message }, "token image fetch failed");
      if (stale) return stale.image;
      throw error;
    }
  }

  /** Null when upstream has no image at that URL (which it reports as a redirect loop or a plain 404). */
  private async fetchUpstream(source: string): Promise<TokenImage | null> {
    const url = new URL(source);
    if (url.protocol !== "https:") throw new ImageError(`refusing to proxy ${url.protocol} image`, 502, "bad_source");
    const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        redirect: "manual",
        signal,
        headers: {
          "User-Agent": BROWSER_USER_AGENT,
          Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
          Referer: `${LONG_APP_ORIGIN}/`,
          "Sec-Fetch-Dest": "image",
          "Sec-Fetch-Mode": "no-cors",
          "Sec-Fetch-Site": "same-site",
        },
      });
    } catch (err) {
      if (signal.aborted) throw new ImageError("long.xyz image fetch timed out", 504, "upstream_timeout");
      throw err;
    }
    if (res.status === 404 || (res.status >= 300 && res.status < 400)) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel();
      const challenged = res.headers.get("cf-mitigated") === "challenge";
      throw new ImageError(
        challenged ? "long.xyz image blocked by a Cloudflare challenge" : `long.xyz image returned ${res.status}`,
        502,
        challenged ? "upstream_challenge" : "upstream",
      );
    }
    const mime = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!EXT_BY_MIME[mime]) {
      await res.body?.cancel();
      throw new ImageError(`long.xyz image has unexpected type ${mime || "(none)"}`, 502, "upstream_type");
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_BYTES) {
      throw new ImageError(`long.xyz image has unexpected size ${bytes.length}`, 502, "upstream_size");
    }
    return { bytes, mime, etag: etagFor(bytes) };
  }

  private async readDisk(key: string): Promise<DiskEntry | undefined> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return undefined;
    }
    const name = names.find((n) => n.startsWith(`${key}.`) && MIME_BY_EXT[n.slice(key.length + 1)]);
    if (!name) return undefined;
    const path = join(this.dir, name);
    try {
      const [bytes, info] = await Promise.all([readFile(path), stat(path)]);
      const mime = MIME_BY_EXT[name.slice(key.length + 1)]!;
      return { image: { bytes, mime, etag: etagFor(bytes) }, at: info.mtimeMs };
    } catch {
      return undefined;
    }
  }

  /** Written atomically; a previous copy under a different extension is removed so lookups stay unambiguous. */
  private async writeDisk(key: string, image: TokenImage): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const name = `${key}.${EXT_BY_MIME[image.mime]}`;
    const tmp = join(this.dir, `${name}.${process.pid}.tmp`);
    await writeFile(tmp, image.bytes);
    await rename(tmp, join(this.dir, name));
    const others = (await readdir(this.dir)).filter(
      (n) => n !== name && n.startsWith(`${key}.`) && MIME_BY_EXT[n.slice(key.length + 1)],
    );
    await Promise.all(others.map((n) => unlink(join(this.dir, n)).catch(() => undefined)));
  }
}

function etagFor(bytes: Buffer): string {
  return `"${createHash("sha1").update(bytes).digest("hex")}"`;
}
