import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LocalAccount } from "viem";
import { SiweMessage } from "siwe";
import { browserFetch } from "../http.js";
import {
  BROWSER_USER_AGENT,
  fetchMetadata,
  LONG_APP_ORIGIN,
  PRIVY_API_URL,
  PRIVY_APP_ID,
  ROBINHOOD_CHAIN_ID,
} from "./constants.js";
import type { Logger } from "../logger.js";

/**
 * Headless Privy session for app.long.xyz using Sign-In With Ethereum.
 *
 * Flow (mirrors @privy-io/react-auth):
 *   POST /api/v1/siwe/init          { address }                       -> { nonce }
 *   POST /api/v1/siwe/authenticate  { message, signature, chainId, walletClientType, connectorType, mode }
 *                                   -> { token, refresh_token, user, ... }
 *   POST /api/v1/sessions           { refresh_token }                 -> { token, refresh_token, ... }
 *
 * Tokens are cached on disk so restarts do not re-login. If Privy demands a captcha on
 * siwe/init, seed the cache with a refresh token copied from the browser (see README).
 */

interface TokenCache {
  token: string;
  refreshToken: string;
  address: string;
  savedAt: string;
  /** Privy client analytics id (privy-ca-id header); must be a UUID and should stay stable. */
  caId?: string;
}

interface PrivyTokens {
  token: string;
  refresh_token: string;
}

export class PrivyAuthError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = "PrivyAuthError";
  }
}

export function jwtExp(token: string): number | undefined {
  const parts = token.split(".");
  const payloadPart = parts[1];
  if (parts.length < 2 || !payloadPart) return undefined;
  try {
    const json = Buffer.from(payloadPart.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const payload = JSON.parse(json) as { exp?: number };
    return typeof payload.exp === "number" ? payload.exp : undefined;
  } catch {
    return undefined;
  }
}

export class PrivySession {
  private cache: TokenCache | undefined;
  private inflight: Promise<string> | undefined;
  private caId: string = randomUUID();

  constructor(
    private readonly account: LocalAccount,
    private readonly cacheDir: string,
    private readonly log: Logger,
    private readonly fetchImpl: typeof fetch = browserFetch,
    private readonly appId: string = PRIVY_APP_ID,
    private readonly apiUrl: string = PRIVY_API_URL,
  ) {}

  get address(): string {
    return this.account.address;
  }

  private get file(): string {
    return join(this.cacheDir, "privy.json");
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      "privy-app-id": this.appId,
      "privy-client": "react-auth:2.0.0",
      "privy-ca-id": this.caId,
      "User-Agent": BROWSER_USER_AGENT,
      Origin: LONG_APP_ORIGIN,
      Referer: `${LONG_APP_ORIGIN}/`,
      "Content-Type": "application/json",
      Accept: "application/json",
      ...fetchMetadata("cross-site"),
      ...extra,
    };
  }

  private async post<T>(path: string, body: unknown, extra: Record<string, string> = {}): Promise<T> {
    const res = await this.fetchImpl(`${this.apiUrl}${path}`, {
      method: "POST",
      headers: this.headers(extra),
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* keep text */
    }
    if (!res.ok) {
      const p = parsed as { error?: string; message?: string } | string;
      const msg = typeof p === "string" ? p : (p.error ?? p.message ?? text);
      throw new PrivyAuthError(`Privy ${path} failed (${res.status}): ${msg}`, res.status, parsed);
    }
    return parsed as T;
  }

  async loadCache(): Promise<void> {
    await mkdir(this.cacheDir, { recursive: true });
    try {
      const raw = JSON.parse(await readFile(this.file, "utf8")) as TokenCache;
      if (raw.caId) this.caId = raw.caId;
      if (raw.address?.toLowerCase() === this.account.address.toLowerCase()) {
        this.cache = raw;
      } else {
        this.log.warn(
          { cached: raw.address, wallet: this.account.address },
          "privy cache is for a different wallet; ignoring",
        );
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }

  /**
   * Adopts a newer cache file. The bot and the dashboard share the file, and a refresh rotates the refresh token,
   * so whichever process refreshed last holds the only good one; the other must read it back before it refreshes
   * with its stale copy, which Privy would refuse and which would then cost a sign-in.
   */
  private async reload(): Promise<boolean> {
    let raw: TokenCache;
    try {
      raw = JSON.parse(await readFile(this.file, "utf8")) as TokenCache;
    } catch {
      return false;
    }
    if (raw.address?.toLowerCase() !== this.account.address.toLowerCase()) return false;
    if (this.cache && (raw.savedAt ?? "") <= (this.cache.savedAt ?? "")) return false;
    if (raw.caId) this.caId = raw.caId;
    this.cache = raw;
    this.log.info({ savedAt: raw.savedAt }, "privy session picked up from disk");
    return true;
  }

  private async saveCache(tokens: PrivyTokens): Promise<void> {
    this.cache = {
      token: tokens.token,
      refreshToken: tokens.refresh_token,
      address: this.account.address,
      savedAt: new Date().toISOString(),
      caId: this.caId,
    };
    await mkdir(this.cacheDir, { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.cache, null, 2), "utf8");
    await rename(tmp, this.file);
  }

  /** Seed the cache with a refresh token copied from the browser (localStorage key privy:refresh_token). */
  async seedRefreshToken(refreshToken: string): Promise<string> {
    await this.saveCache({ token: "", refresh_token: refreshToken });
    return this.refresh();
  }

  /** Returns a token with at least `minTtlSec` of validity left, refreshing or logging in as needed. */
  async getAccessToken(minTtlSec = 300): Promise<string> {
    if (this.inflight) return this.inflight;
    this.inflight = this.ensure(minTtlSec).finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private async ensure(minTtlSec: number): Promise<string> {
    await this.reload();
    const fresh = this.freshToken(minTtlSec);
    if (fresh) return fresh;
    if (this.cache?.refreshToken) {
      const used = this.cache.refreshToken;
      try {
        return await this.refresh();
      } catch (err) {
        this.log.warn({ err: (err as Error).message }, "privy refresh failed");
        // Another process may have rotated the session meanwhile: its file is the one to trust.
        if (await this.reload()) {
          const token = this.freshToken(minTtlSec);
          if (token) return token;
          if (this.cache?.refreshToken && this.cache.refreshToken !== used) {
            try {
              return await this.refresh();
            } catch (again) {
              this.log.warn({ err: (again as Error).message }, "privy refresh failed with the token from disk");
            }
          }
        }
        this.log.warn("falling back to SIWE login");
      }
    }
    return this.login();
  }

  /** The cached access token when it still has `minTtlSec` of life. */
  private freshToken(minTtlSec: number): string | undefined {
    if (!this.cache?.token) return undefined;
    const exp = jwtExp(this.cache.token);
    const now = Math.floor(Date.now() / 1000);
    return exp !== undefined && exp - now > minTtlSec ? this.cache.token : undefined;
  }

  async refresh(): Promise<string> {
    if (!this.cache?.refreshToken) throw new PrivyAuthError("no refresh token cached");
    const auth = this.cache.token ? { Authorization: `Bearer ${this.cache.token}` } : {};
    const tokens = await this.post<PrivyTokens>("/api/v1/sessions", { refresh_token: this.cache.refreshToken }, auth);
    if (!tokens.token) throw new PrivyAuthError("refresh returned no token", undefined, tokens);
    await this.saveCache(tokens);
    this.log.info("privy session refreshed");
    return tokens.token;
  }

  async login(): Promise<string> {
    const address = this.account.address;
    const init = await this.post<{ nonce: string }>("/api/v1/siwe/init", { address });
    if (!init.nonce) throw new PrivyAuthError("siwe/init returned no nonce", undefined, init);
    const message = new SiweMessage({
      domain: new URL(LONG_APP_ORIGIN).host,
      address,
      statement:
        "By signing, you are proving you own this wallet and logging in. This does not initiate a transaction or cost any fees.",
      uri: LONG_APP_ORIGIN,
      version: "1",
      chainId: ROBINHOOD_CHAIN_ID,
      nonce: init.nonce,
      issuedAt: new Date().toISOString(),
      resources: ["https://privy.io"],
    }).prepareMessage();
    const signature = await this.account.signMessage({ message });
    const tokens = await this.post<PrivyTokens>("/api/v1/siwe/authenticate", {
      message,
      signature,
      chainId: `eip155:${ROBINHOOD_CHAIN_ID}`,
      walletClientType: "metamask",
      connectorType: "injected",
      mode: "login-or-sign-up",
    });
    if (!tokens.token) throw new PrivyAuthError("siwe/authenticate returned no token", undefined, tokens);
    await this.saveCache(tokens);
    this.log.info({ address }, "privy SIWE login ok");
    return tokens.token;
  }
}
