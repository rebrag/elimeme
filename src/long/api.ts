import { getAddress, isAddress, isHex, type Address, type Hex } from "viem";
import { browserFetch, multipartForm } from "../http.js";
import { BuilderFeesSchema, LongAssetSchema, type BuilderFees, type LongAsset } from "./assets.js";
import { BestQuoteSchema, type BestQuote, type BestQuoteRequest } from "./swaps.js";
import { longApiPacer, type Pacer } from "./pacer.js";
import {
  BROWSER_USER_AGENT,
  fetchMetadata,
  LAUNCH_FACTORY_ADDRESS,
  LONG_API_KEY,
  LONG_API_URL,
  LONG_APP_ORIGIN,
  ROBINHOOD_CHAIN_ID,
} from "./constants.js";

export class LongApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message);
    this.name = "LongApiError";
  }
}

/**
 * Cloudflare in front of api.long.xyz rate-limits by IP and answers the requests over the line with a managed
 * challenge: a 403 carrying `cf-mitigated: challenge` and an HTML page a script cannot answer. The `Pacer` keeps
 * the process under the line; when a challenge comes anyway the whole process holds off and the request is sent
 * once more after the hold.
 */
export function isChallenge(res: Response): boolean {
  return res.status === 403 && res.headers.get("cf-mitigated") === "challenge";
}

const CHALLENGE_MESSAGE =
  "long.xyz rate limit hit (Cloudflare challenge, 403); this process is holding off and will retry";

/** Reads and uploads answer quickly; a launch preparation may take a while on long.xyz's side. */
const READ_TIMEOUT_MS = 10_000;
const WRITE_TIMEOUT_MS = 30_000;

export interface MetadataInput {
  name: string;
  description: string;
  feeReceiver: Address;
  /** "ipfs://<cid>" */
  imageHash: string;
  socialLinks?: { label: string; url: string }[];
}

export interface PrepareLaunchInput {
  launcher: Address;
  name: string;
  ticker: string;
  numeraire: Address;
  /** "ipfs://<cid>" */
  tokenURI: string;
  feeReceiver: Address;
}

export interface PreparedLaunch {
  to: Address;
  data: Hex;
  expectedAsset: Address;
  deadline: number;
}

function extractMessage(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const { message, error } = body as { message?: unknown; error?: unknown };
  if (typeof message === "string" && message.length > 0) return message;
  if (Array.isArray(message) && message.every((x) => typeof x === "string")) return message.join(", ");
  if (typeof error === "string" && error.length > 0) return error;
  return undefined;
}

export class LongApi {
  constructor(
    private readonly fetchImpl: typeof fetch = browserFetch,
    private readonly baseUrl: string = LONG_API_URL,
    private readonly apiKey: string = LONG_API_KEY,
    /** The bucket this client's requests are paced by; the process-wide one unless a test says otherwise. */
    private readonly pacer: Pacer = longApiPacer,
  ) {}

  /** Where the pacer stands: challenges seen and any hold in force. */
  get pacing(): Pacer["stats"] {
    return this.pacer.stats;
  }

  /** One request with a deadline that starts when the pacer lets it go, not while it queues. */
  private async timed(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await this.fetchImpl(url, { ...init, signal: ctrl.signal });
    } finally {
      clearTimeout(t);
    }
  }

  /**
   * One paced request, sent once more after the process-wide hold when a Cloudflare challenge answers it. Every
   * call here can be re-sent safely: lookups are reads, the IPFS uploads are content-addressed, and
   * prepare-launch only computes calldata.
   */
  private async send(url: string, init: RequestInit, timeoutMs = READ_TIMEOUT_MS): Promise<Response> {
    await this.pacer.acquire();
    let res = await this.timed(url, init, timeoutMs);
    if (!isChallenge(res)) return res;
    await res.body?.cancel();
    this.pacer.challenged();
    await this.pacer.wait();
    await this.pacer.acquire();
    res = await this.timed(url, init, timeoutMs);
    if (isChallenge(res)) this.pacer.challenged();
    return res;
  }

  /**
   * api.long.xyz sits behind Cloudflare bot protection that 403s anything not shaped like the web app's own calls:
   * a browser UA, the app origin and, since 2026-09-20, the fetch-metadata headers (see `fetchMetadata`).
   */
  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      "x-api-key": this.apiKey,
      "User-Agent": BROWSER_USER_AGENT,
      Accept: "application/json, text/plain, */*",
      Origin: LONG_APP_ORIGIN,
      Referer: `${LONG_APP_ORIGIN}/`,
      ...fetchMetadata("same-site"),
      ...extra,
    };
  }

  private async json<T>(res: Response, what: string): Promise<T> {
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* keep text */
    }
    if (!res.ok) {
      const message = isChallenge(res) ? CHALLENGE_MESSAGE : (extractMessage(body) ?? `${what} failed (${res.status})`);
      throw new LongApiError(message, res.status, body);
    }
    return body as T;
  }

  /** Returns the IPFS CID (no ipfs:// prefix). */
  async uploadImage(bytes: Uint8Array, filename: string, mime: string): Promise<string> {
    if (bytes.length === 0) throw new Error("image is empty");
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const res = await this.send(
      `${this.baseUrl}/ipfs/upload-image`,
      { method: "POST", headers: this.headers(), body: multipartForm("image", buffer, filename, mime) },
      WRITE_TIMEOUT_MS,
    );
    const { result } = await this.json<{ result: string }>(res, "image upload");
    if (typeof result !== "string" || result.length === 0) {
      throw new LongApiError("image upload returned no hash", res.status, result);
    }
    return result;
  }

  /** Returns the metadata CID (no ipfs:// prefix). */
  async uploadMetadata(input: MetadataInput): Promise<string> {
    const body = {
      name: input.name,
      description: input.description,
      fee_receiver: input.feeReceiver,
      image_hash: input.imageHash,
      social_links: input.socialLinks ?? [],
      vesting_recipients: [{ address: "0x0000000000000000000000000000000000000000", amount: 0 }],
      categories: [] as string[],
    };
    const res = await this.send(
      `${this.baseUrl}/ipfs/upload-metadata`,
      { method: "POST", headers: this.headers({ "Content-Type": "application/json" }), body: JSON.stringify(body) },
      WRITE_TIMEOUT_MS,
    );
    const { result } = await this.json<{ result: string }>(res, "metadata upload");
    if (typeof result !== "string" || result.length === 0) {
      throw new LongApiError("metadata upload returned no hash", res.status, result);
    }
    return result;
  }

  async prepareLaunch(input: PrepareLaunchInput, privyAccessToken: string): Promise<PreparedLaunch> {
    const res = await this.send(
      `${this.baseUrl}/robinhood/prepare-launch`,
      {
        method: "POST",
        headers: this.headers({ Authorization: `Bearer ${privyAccessToken}`, "Content-Type": "application/json" }),
        body: JSON.stringify(input),
      },
      WRITE_TIMEOUT_MS,
    );
    const body = await this.json<unknown>(res, "launch preparation");
    return validatePreparedLaunch(body, LAUNCH_FACTORY_ADDRESS);
  }

  /**
   * Raw asset lookup; returns the HTTP status, whether `result` was present, and whether a Cloudflare challenge
   * was what answered (after the retry), so a startup check can say so.
   */
  async getAsset(
    token: Address,
    chainId: number = ROBINHOOD_CHAIN_ID,
  ): Promise<{ status: number; indexed: boolean; challenged: boolean }> {
    const res = await this.send(
      `${this.baseUrl}/assets/${token}?chainId=${chainId}`,
      { headers: this.headers() },
      4000,
    );
    if (!res.ok) return { status: res.status, indexed: false, challenged: isChallenge(res) };
    const body = (await res.json()) as { result?: unknown };
    return { status: res.status, indexed: Boolean(body.result), challenged: false };
  }

  async isAssetIndexed(token: Address, chainId: number = ROBINHOOD_CHAIN_ID): Promise<boolean> {
    try {
      return (await this.getAsset(token, chainId)).indexed;
    } catch {
      return false;
    }
  }

  private get(path: string): Promise<Response> {
    return this.send(`${this.baseUrl}${path}`, { headers: this.headers() });
  }

  /** Full asset record (market data, image, socials); null when long.xyz has not indexed the token. */
  async getAssetDetails(token: Address, chainId: number = ROBINHOOD_CHAIN_ID): Promise<LongAsset | null> {
    const res = await this.get(`/assets/${token}?chainId=${chainId}`);
    if (res.status === 404) return null;
    const { result } = await this.json<{ result: unknown }>(res, "asset lookup");
    return LongAssetSchema.parse(result);
  }

  /** Creator-fee balances for `beneficiary` on one launch: claimed and still claimable, raw and in USD. */
  async getBuilderFees(
    token: Address,
    beneficiary: Address,
    chainId: number = ROBINHOOD_CHAIN_ID,
  ): Promise<BuilderFees> {
    const q = new URLSearchParams({ chainId: String(chainId), assetAddress: token, beneficiary });
    const res = await this.get(`/assets/builder-fees?${q}`);
    const { result } = await this.json<{ result: unknown }>(res, "builder fees lookup");
    return BuilderFeesSchema.parse(result);
  }

  /**
   * The best same-chain swap quote long.xyz can find across its routers (Relay, Rialto, 0x), with the
   * transactions `user` must send. Quotes are short-lived: fetch one right before sending it.
   */
  async bestSwapQuote(input: BestQuoteRequest): Promise<BestQuote> {
    // Quotes are short-lived, so a challenged one is reported rather than re-sent after the hold.
    await this.pacer.acquire();
    const res = await this.timed(
      `${this.baseUrl}/swap-quote/best`,
      { method: "POST", headers: this.headers({ "Content-Type": "application/json" }), body: JSON.stringify(input) },
      15_000,
    );
    if (isChallenge(res)) this.pacer.challenged();
    const body = await this.json<unknown>(res, "swap quote");
    return BestQuoteSchema.parse(body);
  }

  /** Asks long.xyz to re-index the fee balances (the app does this a few seconds after a claim confirms). */
  async refreshBuilderFees(
    token: Address,
    beneficiary: Address,
    chainId: number = ROBINHOOD_CHAIN_ID,
  ): Promise<BuilderFees> {
    const res = await this.send(
      `${this.baseUrl}/assets/builder-fees/refresh`,
      {
        method: "POST",
        headers: this.headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({ chainId, assetAddress: token, beneficiary }),
      },
      WRITE_TIMEOUT_MS,
    );
    const { result } = await this.json<{ result: unknown }>(res, "builder fees refresh");
    return BuilderFeesSchema.parse(result);
  }
}

/** Mirrors the checks app.long.xyz performs before signing. */
export function validatePreparedLaunch(
  body: unknown,
  factory: Address,
  now: number = Math.floor(Date.now() / 1000),
): PreparedLaunch {
  if (!body || typeof body !== "object") throw new Error("Launch preparation returned an invalid response");
  const l = body as Record<string, unknown>;
  if (l["chainId"] !== ROBINHOOD_CHAIN_ID) {
    throw new Error(`Launch preparation targets chain ${String(l["chainId"])}, expected ${ROBINHOOD_CHAIN_ID}`);
  }
  const to = l["to"];
  if (typeof to !== "string" || !isAddress(to) || getAddress(to) !== getAddress(factory)) {
    throw new Error("Launch preparation targets an unexpected contract");
  }
  if (l["value"] !== undefined && l["value"] !== "0" && l["value"] !== 0) {
    throw new Error("Launch preparation requested a non-zero value");
  }
  const data = l["data"];
  if (typeof data !== "string" || !isHex(data) || data.length < 10) {
    throw new Error("Launch preparation returned invalid calldata");
  }
  const asset = l["expectedAsset"];
  if (typeof asset !== "string" || !isAddress(asset)) {
    throw new Error("Launch preparation returned an invalid asset address");
  }
  const deadline = Number(l["deadline"]);
  if (!Number.isInteger(deadline) || deadline <= 0) throw new Error("Launch preparation returned an invalid deadline");
  if (deadline <= now) throw new Error(`Launch preparation deadline already passed (${deadline} <= ${now})`);
  return { to: getAddress(to), data, expectedAsset: getAddress(asset), deadline };
}
