import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BaseError, type Address, type PublicClient } from "viem";
import type { CoinNamer } from "../brain/claude.js";
import { coinIdeaPrompt, NAME_MAX_LEN } from "../brain/claude.js";
import { extensionFor, scenePrompt, type ImageService } from "../brain/images.js";
import { composeSystem, type Pairing } from "../brain/namer-prompts.js";
import { borrowedFrom, rankCandidates, type GmgnLogoFinder } from "../brain/reuse.js";
import { pairChoices, type Pair } from "../config/pairs.js";
import { DEFAULT_DESCRIPTION } from "../config/rules.js";
import { PLATFORM_NAMES, type FeedPlatform } from "../feed/platforms.js";
import type { TweetEvent } from "../feed/types.js";
import type { Logger } from "../logger.js";
import { LongApiError, type LongApi } from "../long/api.js";
import type { Clients } from "../long/chain.js";
import { normalizeTicker, tickerCandidates, type TickerReader } from "../long/factory.js";
import { fillDescription, pollIndexed, publishLaunch, TickerReservedError } from "../long/launch.js";
import { PrivyAuthError, type PrivySession } from "../long/privy.js";
import type { SpendLedger } from "../store/spend.js";
import { gasWeiOf } from "./pnl.js";
import { tweetEventFromPost, type FeedService } from "./feed.js";
import type { ChainLaunchSource, PortfolioService } from "./service.js";
import type { DashboardStore } from "./store.js";
import { tweetEventFromView, type TweetService } from "./tweets.js";
import type {
  DeployIdeas,
  DeployRecord,
  DeployRequest,
  GeneratedPrompt,
  Settings,
  SpendTag,
  StagedImage,
  StagedSource,
  TickerCheck,
} from "./types.js";
import type { TxQueue } from "./txqueue.js";

export type DeployErrorStatus = 400 | 404 | 409 | 422 | 502;

export class DeployError extends Error {
  constructor(
    message: string,
    readonly status: DeployErrorStatus,
    readonly code: string,
    readonly deploy?: DeployRecord,
  ) {
    super(message);
    this.name = "DeployError";
  }
}

export interface DeployDeps {
  clients: Clients;
  api: Pick<LongApi, "uploadImage" | "uploadMetadata" | "prepareLaunch" | "isAssetIndexed">;
  privy: Pick<PrivySession, "getAccessToken">;
  factory: TickerReader;
  brain: Pick<CoinNamer, "coinIdea">;
  images: Pick<ImageService, "download" | "generateFresh" | "canGenerate">;
  reuse: Pick<GmgnLogoFinder, "searchAll" | "download">;
  tweets: Pick<TweetService, "get">;
  /** The dashboard's feed, for posts X cannot serve: the other platforms, and X posts already deleted. */
  feed: Pick<FeedService, "post">;
  store: DashboardStore;
  portfolio: Pick<PortfolioService, "invalidate">;
  /** Asked to look again as soon as a launch confirms, so the card shows before the scanner's next pass. */
  chainLaunches: ChainLaunchSource;
  spend: Pick<SpendLedger, "outcome">;
  pairs: Pair[];
  /** Staged pictures live under `<cacheDir>/deploy`. */
  cacheDir: string;
  /** LIVE from the dashboard's environment; without it every deploy is a dry run. */
  envLive: boolean;
  /** Shared with every other sender on this wallet so the dashboard's own sends never race. */
  queue: TxQueue;
  /** The settings in force (models, timeouts, naming versions), re-read for each call. */
  settings: () => Promise<Settings>;
  /** Live bots on this wallet and how many launches each has in flight, from the registry. */
  liveBots: () => Promise<{ pid: number; inFlight: number }[]>;
  log: Logger;
  confirmTimeoutMs?: number;
  /** A pending deploy older than this with no job running here is settled from the chain on read. */
  recheckAfterMs?: number;
  /** How long the gmgn search and the logo downloads may take together. */
  logoTimeoutMs?: number;
  now?: () => number;
}

/** A logo search returns at most this many pictures. */
export const MAX_FOUND_LOGOS = 8;
/** An X post id; anything else can only be a post the feed delivered. */
const SNOWFLAKE = /^\d{1,25}$/;
/** Logos and tweet pictures are small; anything larger is not one. */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What is kept next to a staged picture so a restart still knows what it is. */
interface StagedMeta {
  source: StagedSource;
  mime: string;
  bytes: number;
  borrowed: StagedImage["borrowed"];
  /** Absent on sidecars written before the prompt was kept. */
  generated?: GeneratedPrompt | null;
}

export function stagedImagePath(id: string): string {
  return `/api/deploy/images/${id}`;
}

function shortMessage(err: unknown): string {
  if (err instanceof BaseError) return err.shortMessage;
  return err instanceof Error ? err.message : String(err);
}

/** What a failed deploy tells the page; the cross-process limits get a sentence instead of a status code. */
export function friendlyDeployError(err: unknown): string {
  if (err instanceof LongApiError && err.status === 429) {
    return "long.xyz allows one launch preparation a minute per account, the bot's included; wait a minute and retry";
  }
  if (err instanceof PrivyAuthError) return `long.xyz sign-in failed: ${err.message}`;
  if (err instanceof TickerReservedError) return err.message;
  return shortMessage(err);
}

/**
 * Launches a coin the user decided on, off a feed tweet: the picture is staged first (from the tweet, an upload,
 * a URL, the image model or a gmgn logo), the ticker checked against the factory, and the launch then goes through
 * the same `publishLaunch` as the bot's. A request returns as soon as its record exists; the uploads, the
 * preparation and the transaction run in the background and are visible through the record.
 *
 * Two limits cross process boundaries and can only be reported, not prevented: a live bot on the same wallet
 * signs with its own nonce view, so a launch of its own in the same second collides with this one (the registry's
 * in-flight count is checked first, best effort on a one-second heartbeat), and long.xyz allows one launch
 * preparation a minute per account, so a bot launch within the last minute fails this one with a 429.
 */
export class DeployService {
  private readonly dir: string;
  private readonly recheckAfterMs: number;
  private readonly logoTimeoutMs: number;
  private readonly now: () => number;
  /** Deploys this process is driving; anything else that is pending was orphaned by a restart. */
  private readonly running = new Set<string>();

  constructor(private readonly d: DeployDeps) {
    this.dir = join(d.cacheDir, "deploy");
    this.recheckAfterMs = d.recheckAfterMs ?? 120_000;
    this.logoTimeoutMs = d.logoTimeoutMs ?? 15_000;
    this.now = d.now ?? Date.now;
  }

  async list(): Promise<DeployRecord[]> {
    return Promise.all(this.d.store.deploys.map((r) => this.reconcile(r)));
  }

  async get(id: string): Promise<DeployRecord | undefined> {
    const record = this.d.store.findDeploy(id);
    return record ? this.reconcile(record) : undefined;
  }

  // ---- the ticker ----

  /** Whether the factory would accept the ticker, with free suffixed forms when it is taken. */
  async checkTicker(input: string): Promise<TickerCheck> {
    const normalized = normalizeTicker(input);
    if (!normalized) return { input, normalized: null, available: false, reason: "invalid", suggestions: [] };
    const candidates = tickerCandidates([normalized]);
    const avail = await this.d.factory.availability(candidates);
    if (avail.get(normalized)) return { input, normalized, available: true, reason: null, suggestions: [] };
    const suggestions = candidates.filter((c) => c !== normalized && avail.get(c)).slice(0, 4);
    return { input, normalized, available: false, reason: "taken", suggestions };
  }

  // ---- suggestions ----

  /** The namer's candidates for the post, against the given pair or one it picks; costs one Claude call. */
  async ideas(tweetId: string, pairSymbol?: string): Promise<DeployIdeas> {
    const { event } = await this.tweet(tweetId);
    const settings = await this.d.settings();
    const choices = pairChoices(this.d.pairs);
    let pairing: Pairing;
    if (pairSymbol !== undefined) {
      pairing = { mode: "fixed", pair: this.pair(pairSymbol) };
    } else {
      const fallback = choices[0];
      if (!fallback) throw new DeployError("No pair is available to launch against", 422, "no_pairs");
      pairing = { mode: "namer", choices, fallback };
    }
    const versions = { ticker: settings.tickerSource, name: settings.nameSource };
    const named = await this.d.brain.coinIdea(event, pairing, {
      versions,
      tag: this.tag(event.id, event.authorHandle),
    });
    return {
      tweetId: event.id,
      pair: named.pair.symbol,
      pairOutcome: named.pairOutcome,
      candidates: named.idea.candidates,
      keyword: named.idea.keyword,
      // The same composition the namer just ran with, so the page can show what was asked.
      prompt: {
        model: settings.claudeModel,
        system: composeSystem(versions, pairing)
          .map((block) => block.text)
          .join("\n\n"),
        user: coinIdeaPrompt(event, pairing),
      },
    };
  }

  // ---- pictures ----

  /** Downloads a picture the page already shows (a tweet's, the parent's, the avatar) or one pasted as a URL. */
  async stageUrl(url: string, source: StagedSource): Promise<StagedImage> {
    if (!/^https:\/\//i.test(url)) throw new DeployError("Only https image URLs can be used", 400, "invalid_url");
    let picture;
    try {
      picture = await this.d.images.download(url);
    } catch (err) {
      throw new DeployError(`Could not download the picture: ${shortMessage(err)}`, 502, "download_failed");
    }
    return this.stage(picture.bytes, picture.mime, source, null);
  }

  stageUpload(file: { bytes: Uint8Array; mime: string }): Promise<StagedImage> {
    return this.stage(file.bytes, file.mime, "upload", null);
  }

  /** Draws a picture of the scene with the image model; costs one call. */
  async stageGenerated(tweetId: string, scene: string, pairSymbol: string): Promise<StagedImage> {
    if (!this.d.images.canGenerate) {
      throw new DeployError("OPENAI_API_KEY is not set in this dashboard's environment", 422, "cannot_generate");
    }
    const { event } = await this.tweet(tweetId);
    const pair = this.pair(pairSymbol);
    const settings = await this.d.settings();
    let picture;
    try {
      picture = await this.d.images.generateFresh(
        scene,
        pair.name,
        event.id,
        settings.generateImageTimeoutMs,
        this.tag(event.id, event.authorHandle),
      );
    } catch (err) {
      throw new DeployError(`Image generation failed: ${shortMessage(err)}`, 502, "generate_failed");
    }
    // The prompt as `generateFresh` composes it, kept with the picture so the page can show it.
    const generated = { model: settings.imageModel, prompt: scenePrompt(scene, pair.name) };
    return this.stage(picture.bytes, picture.mime, "generated", null, generated);
  }

  /**
   * The logos of proven gmgn coins named like the coin, best first and each picture once, the way the bot's reuse
   * mode would rank them; every one is copied here so the page can show them, since gmgn's CDN will not serve a
   * browser directly.
   */
  async stageLogos(tweetId: string, name: string, ticker: string): Promise<StagedImage[]> {
    const normalized = normalizeTicker(ticker);
    if (!normalized) throw new DeployError("The ticker must be 1 to 15 letters", 400, "invalid_ticker");
    await this.tweet(tweetId);
    const settings = await this.d.settings();
    const deadline = this.now() + this.logoTimeoutMs;
    const remaining = () => Math.max(1, deadline - this.now());
    const candidates = [{ name: name.trim(), ticker: normalized }];
    let coins;
    try {
      ({ coins } = await this.d.reuse.searchAll({ candidates }, AbortSignal.timeout(remaining())));
    } catch (err) {
      throw new DeployError(`gmgn.ai search failed: ${shortMessage(err)}`, 502, "search_failed");
    }
    const ranked = rankCandidates({ candidates, free: [normalized] }, coins, settings.reuseMinAthMcap).slice(
      0,
      MAX_FOUND_LOGOS,
    );
    const copies = await Promise.allSettled(
      ranked.map(async (r) => {
        const borrowed = borrowedFrom(r);
        const { bytes, mime } = await this.d.reuse.download(borrowed.logoUrl, AbortSignal.timeout(remaining()));
        return this.stage(bytes, mime, "found", borrowed);
      }),
    );
    const found: StagedImage[] = [];
    for (const c of copies) {
      if (c.status === "fulfilled") found.push(c.value);
      else this.d.log.warn({ err: shortMessage(c.reason) }, "a found logo could not be copied");
    }
    this.d.log.info({ tweetId, name, ticker: normalized, coins: coins.length, found: found.length }, "logos found");
    return found;
  }

  /** A staged picture's bytes for the page; null when the id names nothing. */
  async image(id: string): Promise<{ bytes: Buffer; mime: string; etag: string } | null> {
    const meta = await this.meta(id);
    if (!meta) return null;
    try {
      const bytes = await readFile(this.file(id, meta.mime));
      return { bytes, mime: meta.mime, etag: `"${id}"` };
    } catch {
      return null;
    }
  }

  private async stage(
    bytes: Uint8Array,
    mime: string,
    source: StagedSource,
    borrowed: StagedImage["borrowed"],
    generated: GeneratedPrompt | null = null,
  ): Promise<StagedImage> {
    const type = mime.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!type.startsWith("image/")) throw new DeployError(`Not an image (${type || "no type"})`, 422, "bad_image");
    if (bytes.length === 0) throw new DeployError("The picture is empty", 422, "bad_image");
    if (bytes.length > MAX_IMAGE_BYTES) throw new DeployError("The picture is over 8 MB", 422, "bad_image");
    const id = randomUUID();
    const meta: Required<StagedMeta> = { source, mime: type, bytes: bytes.length, borrowed, generated };
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.file(id, type), bytes);
    await writeFile(this.metaFile(id), JSON.stringify(meta), "utf8");
    return { id, url: stagedImagePath(id), ...meta };
  }

  private file(id: string, mime: string): string {
    return join(this.dir, `${id}.${extensionFor(mime)}`);
  }

  private metaFile(id: string): string {
    return join(this.dir, `${id}.json`);
  }

  private async meta(id: string): Promise<StagedMeta | null> {
    if (!UUID.test(id)) return null;
    try {
      return JSON.parse(await readFile(this.metaFile(id), "utf8")) as StagedMeta;
    } catch {
      return null;
    }
  }

  // ---- the launch ----

  async start(req: DeployRequest): Promise<DeployRecord> {
    const ticker = normalizeTicker(req.ticker);
    if (!ticker) throw new DeployError("The ticker must be 1 to 15 letters", 400, "invalid_ticker");
    const name = req.name.trim();
    if (name.length === 0 || name.length > NAME_MAX_LEN) {
      throw new DeployError(`The name must be 1 to ${NAME_MAX_LEN} characters`, 400, "invalid_name");
    }
    const website = req.website?.trim() || null;
    if (website && !/^https?:\/\/\S+$/i.test(website)) {
      throw new DeployError("The website must be an http(s) URL", 400, "invalid_website");
    }
    const pair = this.pair(req.pair);
    const meta = await this.meta(req.imageId);
    if (!meta) throw new DeployError("Unknown picture; stage one first", 404, "unknown_image");
    const { event: tweet, platform } = await this.tweet(req.tweetId);

    const pending = this.d.store.pendingDeployFor(ticker);
    if (pending) {
      const current = await this.reconcile(pending);
      if (current.status === "pending") {
        throw new DeployError(`$${ticker} is already being launched`, 409, "deploy_pending", current);
      }
    }
    const avail = await this.d.factory.availability([ticker]);
    if (!avail.get(ticker)) throw new DeployError(`$${ticker} is taken or reserved`, 409, "ticker_taken");
    const busy = (await this.d.liveBots()).filter((b) => b.inFlight > 0);
    if (busy.length > 0) {
      throw new DeployError(
        `The live bot (pid ${busy.map((b) => b.pid).join(", ")}) has a launch in flight; wait for it to finish`,
        409,
        "bot_busy",
      );
    }

    const record = this.d.store.upsertDeploy({
      id: randomUUID(),
      tweetId: tweet.id,
      tweetUrl: tweet.url,
      platform,
      handle: tweet.authorHandle,
      name,
      ticker,
      pairSymbol: pair.symbol,
      numeraire: pair.address as Address,
      image: { id: req.imageId, source: meta.source, borrowed: meta.borrowed },
      website,
      description: req.description?.trim() || DEFAULT_DESCRIPTION,
      dryRun: !this.d.envLive,
      status: "pending",
      step: "queued",
      startedAt: new Date(this.now()).toISOString(),
      finishedAt: null,
      imageCid: null,
      metadataCid: null,
      txHash: null,
      tokenAddress: null,
      gasWei: null,
      error: null,
    });
    this.running.add(record.id);
    void this.execute(record, meta).finally(() => this.running.delete(record.id));
    return record;
  }

  private update(record: DeployRecord, patch: Partial<DeployRecord>): DeployRecord {
    return this.d.store.upsertDeploy({ ...record, ...patch });
  }

  private async execute(initial: DeployRecord, meta: StagedMeta): Promise<void> {
    let rec = initial;
    const { log } = this.d;
    try {
      const privyToken = await this.d.privy.getAccessToken();
      const bytes = await readFile(this.file(rec.image.id, meta.mime));
      const socialLinks = [{ label: PLATFORM_NAMES[rec.platform], url: rec.tweetUrl }];
      if (rec.website) socialLinks.push({ label: "Website", url: rec.website });
      const published = await publishLaunch(
        {
          clients: this.d.clients,
          api: this.d.api,
          log,
          onStep: (step) => {
            rec = this.update(rec, { step });
          },
          send: (fn) => this.d.queue.run(fn),
          confirmTimeoutMs: this.d.confirmTimeoutMs,
        },
        {
          name: rec.name,
          ticker: rec.ticker,
          description: fillDescription(rec.description, { authorHandle: rec.handle, url: rec.tweetUrl }),
          numeraire: rec.numeraire,
          image: { bytes, mime: meta.mime, filename: `${rec.image.id}.${extensionFor(meta.mime)}` },
          socialLinks,
          privyToken,
          live: !rec.dryRun,
          detail: { deploy: rec.id, pairSymbol: rec.pairSymbol },
        },
      );
      rec = this.update(rec, {
        status: "confirmed",
        step: "done",
        finishedAt: new Date(this.now()).toISOString(),
        imageCid: published.imageCid,
        metadataCid: published.metadataCid,
        txHash: published.txHash,
        tokenAddress: published.tokenAddress,
        gasWei: published.gasWei === null ? null : published.gasWei.toString(),
      });
      this.d.spend.outcome(rec.tweetId, "launched", `${rec.name} ($${rec.ticker})`, rec.dryRun);
      log.info(
        {
          id: rec.id,
          name: rec.name,
          ticker: rec.ticker,
          token: rec.tokenAddress,
          txHash: rec.txHash,
          dryRun: rec.dryRun,
        },
        rec.dryRun ? "manual deploy dry run complete" : "manual deploy confirmed",
      );
      if (!rec.dryRun) {
        this.d.portfolio.invalidate();
        void this.d.chainLaunches.launches("revalidate").catch(() => undefined);
        void pollIndexed(this.d.api, log, published.tokenAddress);
      }
    } catch (err) {
      const error = friendlyDeployError(err);
      rec = this.update(rec, { status: "failed", finishedAt: new Date(this.now()).toISOString(), error });
      this.d.spend.outcome(rec.tweetId, "failed", error, rec.dryRun);
      log.warn({ id: rec.id, ticker: rec.ticker, step: rec.step, err: error }, "manual deploy failed");
    }
  }

  /** A pending record nobody is driving (the server restarted mid-launch) is settled from the chain, or failed. */
  private async reconcile(record: DeployRecord): Promise<DeployRecord> {
    if (record.status !== "pending" || this.running.has(record.id)) return record;
    if (this.now() - Date.parse(record.startedAt) < this.recheckAfterMs) return record;
    const finishedAt = new Date(this.now()).toISOString();
    if (!record.txHash) {
      return this.update(record, {
        status: "failed",
        finishedAt,
        error: "Interrupted before the transaction was sent",
      });
    }
    try {
      const receipt = await (this.d.clients.publicClient as PublicClient).getTransactionReceipt({
        hash: record.txHash,
      });
      const ok = receipt.status === "success";
      const settled = this.update(record, {
        status: ok ? "confirmed" : "failed",
        step: ok ? "done" : record.step,
        finishedAt,
        gasWei: gasWeiOf(receipt).toString(),
        error: ok ? null : "Transaction reverted",
      });
      if (ok) this.d.portfolio.invalidate();
      return settled;
    } catch {
      return record;
    }
  }

  // ---- helpers ----

  /** The post as the namer and the launcher want it: from X when it is an X post X still serves, else from the feed. */
  private async tweet(id: string): Promise<{ event: TweetEvent; platform: FeedPlatform }> {
    if (SNOWFLAKE.test(id)) {
      const view = await this.d.tweets.get(id);
      if (view) return { event: tweetEventFromView(view), platform: "x" };
    }
    const post = this.d.feed.post(id);
    if (post) return { event: tweetEventFromPost(post), platform: post.platform };
    throw new DeployError(
      SNOWFLAKE.test(id)
        ? "X will not serve that post (deleted, protected, or not fetched) and the feed no longer has it"
        : "That post is no longer in the feed",
      404,
      "tweet_unavailable",
    );
  }

  private pair(symbol: string): Pair {
    const pair = this.d.pairs.find((p) => p.symbol.toUpperCase() === symbol.toUpperCase());
    if (!pair || pair.available === false)
      throw new DeployError(`Unknown or unavailable pair ${symbol}`, 400, "unknown_pair");
    return pair;
  }

  private tag(tweetId: string, handle: string): SpendTag {
    return { tweetId, handle, ruleId: "manual", dryRun: !this.d.envLive };
  }
}
