import { mkdtempSync, readdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  ImageError,
  TokenImageProxy,
  refusedImageKey,
  refusedImagePath,
  tokenImageKey,
  tokenImagePath,
} from "../src/dashboard/images.js";

const TOKEN = "0xd3913e4AcEd9a4f73cEdfB479Cefd3DB9af31E18";
const SOURCE = `https://storage.long.xyz/tokens/${TOKEN.toLowerCase()}.png`;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
/** The proxy runs on a fake clock so freshness windows can be crossed without waiting. */
const START = 1_700_000_000_000;

type Reply = { status: number; body?: Buffer; type?: string; headers?: Record<string, string> } | Error;

function build(replies: Reply[]) {
  const cacheDir = mkdtempSync(join(tmpdir(), "elimeme-images-"));
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fetchImpl = vi.fn((input: string | URL, init?: RequestInit) => {
    calls.push({ url: input instanceof URL ? input.href : input, init });
    const reply = replies.shift();
    if (!reply) throw new Error("unexpected fetch");
    if (reply instanceof Error) return Promise.reject(reply);
    const headers = new Headers(reply.headers ?? {});
    if (reply.type) headers.set("content-type", reply.type);
    return Promise.resolve(
      new Response(reply.status >= 300 ? null : new Uint8Array(reply.body ?? PNG), { status: reply.status, headers }),
    );
  });
  let now = START;
  const log = { warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  const proxy = new TokenImageProxy({
    cacheDir,
    log: log as never,
    fetchImpl: fetchImpl as unknown as typeof fetch,
    now: () => now,
  });
  return {
    proxy,
    calls,
    log,
    cacheDir,
    advance: (ms: number) => {
      now += ms;
    },
    files: () => {
      try {
        return readdirSync(join(cacheDir, "token-images"));
      } catch {
        return [];
      }
    },
  };
}

describe("TokenImageProxy", () => {
  it("names the dashboard routes the cards load from", () => {
    expect(tokenImagePath(TOKEN)).toBe(`/api/tokens/${TOKEN}/image`);
    expect(refusedImagePath("11:account:roblox:RBLX")).toBe("/api/refused/11%3Aaccount%3Aroblox%3ARBLX/image");
  });

  it("keys the cache by token address or a file-safe refusal id, and nothing else", () => {
    expect(tokenImageKey(TOKEN)).toBe(TOKEN.toLowerCase());
    expect(tokenImageKey("not-an-address")).toBeUndefined();
    expect(refusedImageKey("11:account:roblox:RBLX")).toBe("refused-11-account-roblox-rblx");
    expect(refusedImageKey("../etc")).toBeUndefined();
    expect(refusedImageKey("")).toBeUndefined();
    expect(refusedImageKey("//")).toBeUndefined();
  });

  it("asks gmgn.ai for a borrowed logo the way gmgn's own page would", async () => {
    const { proxy, calls, files } = build([{ status: 200, type: "image/webp" }]);
    const image = await proxy.get("refused-11-x", "https://gmgn.ai/external-res/abc_v2.webp");
    expect(image?.mime).toBe("image/webp");
    const headers = calls[0]!.init!.headers as Record<string, string>;
    expect(headers.Referer).toBe("https://gmgn.ai/");
    expect(headers["Sec-Fetch-Site"]).toBe("same-origin");
    expect(files()).toEqual(["refused-11-x.webp"]);
  });

  it("fetches once with browser-shaped headers, stores the logo on disk and serves it from there", async () => {
    const { proxy, calls, files } = build([{ status: 200, type: "image/png" }]);
    const first = await proxy.get(TOKEN.toLowerCase(), SOURCE);
    expect(first?.mime).toBe("image/png");
    expect(first?.bytes.equals(PNG)).toBe(true);
    expect(first?.etag).toMatch(/^"[0-9a-f]{40}"$/);
    expect(files()).toEqual([`${TOKEN.toLowerCase()}.png`]);

    const init = calls[0]!.init!;
    expect(init.redirect).toBe("manual");
    const headers = init.headers as Record<string, string>;
    expect(headers["Sec-Fetch-Dest"]).toBe("image");
    expect(headers["Sec-Fetch-Mode"]).toBe("no-cors");
    expect(headers.Referer).toBe("https://app.long.xyz/");
    expect(headers["Sec-Fetch-Site"]).toBe("same-site");
    expect(headers["User-Agent"]).toContain("Mozilla/5.0");

    const again = await proxy.get(TOKEN.toLowerCase(), SOURCE);
    expect(again?.etag).toBe(first?.etag);
    expect(calls).toHaveLength(1);
  });

  it("collapses concurrent requests for the same logo into one fetch", async () => {
    const { proxy, calls } = build([{ status: 200, type: "image/webp" }]);
    const [a, b, c] = await Promise.all([
      proxy.get(TOKEN.toLowerCase(), SOURCE),
      proxy.get(TOKEN.toLowerCase(), SOURCE),
      proxy.get(TOKEN.toLowerCase(), SOURCE),
    ]);
    expect(calls).toHaveLength(1);
    expect(a?.mime).toBe("image/webp");
    expect(b?.etag).toBe(a?.etag);
    expect(c?.etag).toBe(a?.etag);
  });

  it("treats the resizer's redirect loop and a 404 as no image, remembered for a while", async () => {
    const { proxy, calls, advance } = build([
      { status: 307, headers: { location: SOURCE } },
      { status: 404 },
      { status: 200, type: "image/png" },
    ]);
    expect(await proxy.get(TOKEN.toLowerCase(), SOURCE)).toBeNull();
    expect(await proxy.get(TOKEN.toLowerCase(), SOURCE)).toBeNull();
    expect(calls).toHaveLength(1);
    advance(6 * 60 * 1000);
    expect(await proxy.get(TOKEN.toLowerCase(), SOURCE)).toBeNull();
    expect(calls).toHaveLength(2);
    advance(6 * 60 * 1000);
    expect((await proxy.get(TOKEN.toLowerCase(), SOURCE))?.mime).toBe("image/png");
    expect(calls).toHaveLength(3);
  });

  it("surfaces a Cloudflare challenge as an ImageError and does not hammer upstream", async () => {
    const { proxy, calls, log } = build([{ status: 403, type: "text/html", headers: { "cf-mitigated": "challenge" } }]);
    await expect(proxy.get(TOKEN.toLowerCase(), SOURCE)).rejects.toMatchObject({
      name: "ImageError",
      status: 502,
      code: "upstream_challenge",
    });
    await expect(proxy.get(TOKEN.toLowerCase(), SOURCE)).rejects.toBeInstanceOf(ImageError);
    expect(calls).toHaveLength(1);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it("rejects responses that are not images", async () => {
    const { proxy, files } = build([{ status: 200, type: "text/html" }]);
    await expect(proxy.get(TOKEN.toLowerCase(), SOURCE)).rejects.toMatchObject({ code: "upstream_type" });
    expect(files()).toEqual([]);
  });

  it("refetches a stale copy and falls back to it when upstream is down", async () => {
    const fresh = Buffer.from("fresh-bytes");
    const { proxy, calls, cacheDir, advance, files } = build([
      { status: 200, type: "image/png" },
      new Error("socket hang up"),
      { status: 200, type: "image/jpeg", body: fresh },
    ]);
    const first = await proxy.get(TOKEN.toLowerCase(), SOURCE);
    // Age the file past the freshness window rather than waiting for it.
    const old = new Date(START - 8 * 24 * 60 * 60 * 1000);
    utimesSync(join(cacheDir, "token-images", `${TOKEN.toLowerCase()}.png`), old, old);

    const stale = await proxy.get(TOKEN.toLowerCase(), SOURCE);
    expect(calls).toHaveLength(2);
    expect(stale?.etag).toBe(first?.etag);

    advance(6 * 60 * 1000);
    const replaced = await proxy.get(TOKEN.toLowerCase(), SOURCE);
    expect(calls).toHaveLength(3);
    expect(replaced?.mime).toBe("image/jpeg");
    expect(replaced?.bytes.equals(fresh)).toBe(true);
    expect(files()).toEqual([`${TOKEN.toLowerCase()}.jpg`]);
  });

  it("names the host in its errors", async () => {
    const { proxy } = build([{ status: 500 }]);
    await expect(proxy.get("refused-1", "https://gmgn.ai/external-res/x.webp")).rejects.toMatchObject({
      message: "gmgn.ai image returned 500",
    });
  });
});
