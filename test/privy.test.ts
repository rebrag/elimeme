import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PrivySession } from "../src/long/privy.js";

const account = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const log = pino({ level: "silent" });

const urlOf = (input: string | URL | Request): string =>
  typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
const bodyOf = (init: RequestInit | undefined): string => (typeof init?.body === "string" ? init.body : "{}");

/** An unsigned JWT whose payload carries `exp` seconds from now, which is all the session reads from it. */
function jwt(ttlSec: number, label: string): string {
  const b64 = (s: string) => Buffer.from(s).toString("base64url");
  return `${b64('{"alg":"none"}')}.${b64(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + ttlSec, label }))}.x`;
}

interface Cache {
  token: string;
  refreshToken: string;
  address: string;
  savedAt: string;
}

describe("PrivySession shared cache", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-privy-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const file = () => join(dir, "privy.json");
  const write = (c: Cache) => writeFile(file(), JSON.stringify(c), "utf8");
  const read = async (): Promise<Cache> => JSON.parse(await readFile(file(), "utf8")) as Cache;

  it("uses a fresher token another process saved instead of refreshing with its own stale copy", async () => {
    await write({
      token: jwt(60, "old"),
      refreshToken: "r-old",
      address: account.address,
      savedAt: "2026-09-26T10:00:00Z",
    });
    const calls: string[] = [];
    const session = new PrivySession(account, dir, log, (url) => {
      calls.push(urlOf(url));
      return Promise.reject(new Error("network must not be used"));
    });
    await session.loadCache();
    // The bot refreshed meanwhile and rotated the refresh token.
    const fresh = jwt(3600, "fresh");
    await write({ token: fresh, refreshToken: "r-new", address: account.address, savedAt: "2026-09-26T10:05:00Z" });
    expect(await session.getAccessToken()).toBe(fresh);
    expect(calls).toEqual([]);
  });

  it("re-reads the file when its refresh is refused and retries with the rotated token", async () => {
    await write({
      token: jwt(10, "old"),
      refreshToken: "r-old",
      address: account.address,
      savedAt: "2026-09-26T10:00:00Z",
    });
    const rotated = jwt(3600, "rotated");
    const refreshed = jwt(3600, "refreshed");
    const seen: string[] = [];
    const session = new PrivySession(account, dir, log, async (url, init) => {
      const body = JSON.parse(bodyOf(init)) as { refresh_token?: string };
      seen.push(body.refresh_token ?? "?");
      if (!urlOf(url).endsWith("/api/v1/sessions")) return new Response("nope", { status: 500 });
      if (body.refresh_token === "r-old") {
        // The other process rotated the session while this refresh was on the wire.
        await write({
          token: rotated,
          refreshToken: "r-new",
          address: account.address,
          savedAt: "2026-09-26T10:05:00Z",
        });
        return Response.json({ error: "refresh token revoked" }, { status: 401 });
      }
      return Response.json({ token: refreshed, refresh_token: "r-newer" });
    });
    await session.loadCache();
    // The rotated file lands during the first refresh, so the first attempt goes out with the stale token.
    expect(await session.getAccessToken()).toBe(rotated);
    expect(seen).toEqual(["r-old"]);
    expect((await read()).refreshToken).toBe("r-new");
  });

  it("refreshes with the token from disk when the fresher file has no usable access token", async () => {
    await write({
      token: jwt(10, "old"),
      refreshToken: "r-old",
      address: account.address,
      savedAt: "2026-09-26T10:00:00Z",
    });
    const refreshed = jwt(3600, "refreshed");
    const seen: string[] = [];
    const session = new PrivySession(account, dir, log, async (_url, init) => {
      const body = JSON.parse(bodyOf(init)) as { refresh_token?: string };
      seen.push(body.refresh_token ?? "?");
      if (body.refresh_token === "r-old") {
        await write({ token: "", refreshToken: "r-new", address: account.address, savedAt: "2026-09-26T10:05:00Z" });
        return Response.json({ error: "refresh token revoked" }, { status: 401 });
      }
      return Response.json({ token: refreshed, refresh_token: "r-newer" });
    });
    await session.loadCache();
    expect(await session.getAccessToken()).toBe(refreshed);
    expect(seen).toEqual(["r-old", "r-new"]);
    expect((await read()).refreshToken).toBe("r-newer");
  });
});
