import { formatEther, type Address, type Hex } from "viem";
import type { Clients } from "./chain.js";
import type { LongApi, PreparedLaunch } from "./api.js";
import type { PrivySession } from "./privy.js";
import { freeTickers, type FreeTickers, type TickerReader } from "./factory.js";
import { NO_IMAGE, type CoinNamer, type CoinIdea, type ImageCheck } from "../brain/claude.js";
import type { ImageBytes, ImageService } from "../brain/images.js";
import type { LogoFinder } from "../brain/reuse.js";
import type { ImageMode, ResolvedRule } from "../config/rules.js";
import { effectiveImageMode } from "../config/settings.js";
import type { ImageSource, LaunchImage, ReuseMissPolicy, SpendTag } from "../dashboard/types.js";
import type { ParentFetcher } from "../feed/parent.js";
import type { TweetEvent } from "../feed/types.js";
import type { Logger } from "../logger.js";
import { ROBINHOOD_EXPLORER_URL } from "./constants.js";

/** What the launcher reads from the runtime settings; snapshotted once per launch. */
export interface LaunchSettings {
  /** Whether this launch may send the transaction. */
  live: boolean;
  /** Global image policy; "rules" keeps each rule's own mode. */
  imageSource: ImageSource;
  /** On a `reuse` mode miss: skip the launch, or fall through to the rule's fallbacks. */
  reuseMissPolicy: ReuseMissPolicy;
  /** Cap for opportunistic generation when a `cached` rule has nothing cached. */
  liveImageTimeoutMs: number;
  /** Cap for the fresh per-tweet picture on `generate` rules. */
  generateImageTimeoutMs: number;
}

export interface LaunchDeps {
  clients: Clients;
  api: LongApi;
  privy: PrivySession;
  factory: TickerReader;
  brain: CoinNamer;
  images: ImageService;
  reuse: LogoFinder;
  parents: ParentFetcher;
  log: Logger;
  /** The settings in force, read at the start of each launch so a change mid-flight cannot mix policies. */
  settings: () => LaunchSettings;
}

export interface LaunchResult {
  dryRun: boolean;
  name: string;
  ticker: string;
  pairSymbol: string;
  numeraire: Address;
  idea: CoinIdea;
  /** How the picture was chosen: the mode after the global override, where it came from, and any reuse search. */
  image: LaunchImage;
  imageCid: string;
  metadataCid: string;
  prepared: PreparedLaunch;
  txHash: Hex | null;
  tokenAddress: Address;
  timings: Record<string, number>;
}

/** The rule matched but the tweet failed a check that only a model can make (e.g. the picture is not a meme). */
export class LaunchSkipped extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "LaunchSkipped";
  }
}

function fill(template: string, tweet: TweetEvent): string {
  return template.replace(/\{handle\}/g, tweet.authorHandle).replace(/\{tweetUrl\}/g, tweet.url);
}

export class Launcher {
  constructor(private readonly d: LaunchDeps) {}

  async launch(tweet: TweetEvent, rule: ResolvedRule): Promise<LaunchResult> {
    const t0 = Date.now();
    const timings: Record<string, number> = {};
    const mark = (k: string) => (timings[k] = Date.now() - t0);
    const { log } = this.d;
    const settings = this.d.settings();
    const mode = effectiveImageMode(rule, settings.imageSource);
    const pair = rule.pair;
    const wallet = this.d.clients.account.address;
    // Every paid call below is booked against this tweet, so the dashboard can say what each launch cost.
    const tag: SpendTag = { tweetId: tweet.id, handle: tweet.authorHandle, ruleId: rule.id, dryRun: !settings.live };

    // 0. A reply or quote is named together with its parent post; the feed only names the parent, so fetch its text.
    if (tweet.parent && !tweet.parent.text && tweet.parent.mediaUrls.length === 0) {
      const parent = await this.d.parents.fetch(tweet.parent.id);
      if (parent) tweet = { ...tweet, parent };
      mark("parent");
    }

    // 1. Fetch the tweet's picture (every mode can use it), let Claude classify it when a rule needs the verdict,
    //    and refuse early when it must be a meme.
    const firstImage = tweet.mediaUrls[0];
    const picture: Promise<ImageBytes | undefined> = firstImage
      ? this.d.images.download(firstImage).catch((err: Error) => {
          log.warn({ err: err.message, image: firstImage }, "tweet image download failed");
          return undefined;
        })
      : Promise.resolve(undefined);
    const inspection: Promise<ImageCheck> =
      firstImage && (rule.requireMeme || mode === "cached")
        ? picture
            .then((p) => (p ? this.d.brain.inspectImage(p, tag) : NO_IMAGE))
            .catch((err: Error) => {
              log.warn({ err: err.message, image: firstImage }, "image inspection failed");
              return NO_IMAGE;
            })
        : Promise.resolve(NO_IMAGE);
    if (rule.requireMeme) {
      const check = await inspection;
      mark("meme-check");
      if (!check.isMeme) throw new LaunchSkipped(`image is not a meme: ${firstImage ?? "(none)"}`);
    }

    // 2. Think and authenticate concurrently.
    // The keyword only themes the cached fallback picture; on generate rules it would steer the idea away from the tweet.
    const hint = mode === "generate" ? undefined : rule.keyword;
    const [idea, token, check, tweetPicture] = await Promise.all([
      this.d.brain.coinIdea(tweet, pair, hint, tag),
      this.d.privy.getAccessToken(),
      inspection,
      picture,
    ]);
    mark("think");
    log.info({ idea, check, image: firstImage, parent: tweet.parent?.url, imageMode: mode }, "coin idea");

    // 3. Free tickers and the picture together. On a reuse launch the logo decides the ticker: the best proven coin
    //    whose symbol is a free candidate; otherwise the first free candidate.
    const tickers = freeTickers(this.d.factory, idea.ticker, idea.alternates);
    const [{ image, reuse }, { candidates, free }] = await Promise.all([
      this.chooseImage(rule, mode, settings, idea, tweet, tweetPicture, check, tag, tickers),
      tickers,
    ]);
    const ticker = reuse?.borrowed?.ticker ?? free[0];
    mark("image+ticker");
    log.info(
      { ticker, candidates, free, borrowed: reuse?.borrowed?.symbol ?? null, imageSource: image.source },
      "ticker and image chosen",
    );
    const imageRecord: LaunchImage = { mode, source: image.source, reuse };

    // 4. IPFS uploads (sequential: metadata needs the image CID).
    const imageCid = await this.d.api.uploadImage(image.bytes, image.filename, image.mime);
    mark("upload-image");
    // Description is a template fill, not model output: every generated token sits on the launch critical path.
    const metadataCid = await this.d.api.uploadMetadata({
      name: idea.name,
      description: fill(rule.description, tweet),
      feeReceiver: wallet,
      imageHash: `ipfs://${imageCid}`,
      socialLinks: [{ label: "X", url: tweet.url }],
    });
    mark("upload-metadata");

    // 5. Backend prepares the launch calldata (pair == numeraire).
    const prepared = await this.d.api.prepareLaunch(
      {
        launcher: wallet,
        name: idea.name,
        ticker,
        numeraire: pair.address as Address,
        tokenURI: `ipfs://${metadataCid}`,
        feeReceiver: wallet,
      },
      token,
    );
    mark("prepare");
    log.info(
      { to: prepared.to, expectedAsset: prepared.expectedAsset, deadline: prepared.deadline },
      "launch prepared",
    );

    const base = {
      name: idea.name,
      ticker,
      pairSymbol: pair.symbol,
      numeraire: pair.address as Address,
      idea,
      image: imageRecord,
      imageCid,
      metadataCid,
      prepared,
      tokenAddress: prepared.expectedAsset,
      timings,
    };

    if (!settings.live) {
      log.warn({ ...base, calldataBytes: (prepared.data.length - 2) / 2 }, "DRY RUN: would send launch tx");
      return { ...base, dryRun: true, txHash: null };
    }

    // 6. Send it.
    const { walletClient, publicClient, account } = this.d.clients;
    let txHash: Hex;
    try {
      txHash = await walletClient.sendTransaction({ account, to: prepared.to, data: prepared.data, value: 0n });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("TickerReserved")) {
        throw new Error(`Ticker ${ticker} was reserved between check and send: ${msg}`, { cause: err });
      }
      throw err;
    }
    mark("broadcast");
    log.info({ txHash, explorer: `${ROBINHOOD_EXPLORER_URL}/tx/${txHash}` }, "launch tx broadcast");

    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, confirmations: 2, timeout: 120_000 });
    mark("confirmed");
    if (receipt.status !== "success") throw new Error(`Launch transaction ${txHash} reverted`);
    log.info(
      {
        txHash,
        token: prepared.expectedAsset,
        url: `https://app.long.xyz/tokens/${prepared.expectedAsset}`,
        gasUsed: receipt.gasUsed.toString(),
      },
      "launch confirmed",
    );

    void this.pollIndexed(prepared.expectedAsset);
    return { ...base, dryRun: false, txHash };
  }

  /**
   * Image policy by mode (the rule's own, or the global override), each step falling through to the next on failure:
   *   tweet     the tweet's own picture
   *   generate  redraw the tweet's (or parent post's) picture into a logo, else draw the idea's scene from scratch
   *   cached    the tweet's picture if it shows an animal
   *   reuse     the logo of the best-selling existing gmgn.ai coin with the same name, or whose symbol is a free
   *             ticker candidate (which then becomes the ticker); with the "skip" miss policy a miss ends the launch
   *             here instead of falling through
   * then the pre-generated keyword picture, an opportunistic keyword generation (not for `generate`, which
   * already tried), and finally the rule's fallback file.
   *
   * Returns the reuse search alongside the picture so the launch record keeps the words tried even on a miss.
   * `tickers` is awaited only by the reuse search, alongside its queries, so the chain check overlaps them.
   */
  private async chooseImage(
    rule: ResolvedRule,
    mode: ImageMode,
    settings: LaunchSettings,
    idea: CoinIdea,
    tweet: TweetEvent,
    tweetPicture: ImageBytes | undefined,
    check: ImageCheck,
    tag: SpendTag,
    tickers: Promise<FreeTickers>,
  ): Promise<{ image: ImageBytes; reuse: LaunchImage["reuse"] }> {
    // The derived promise exists only on this branch; the launcher awaits `tickers` itself, so a failed chain check
    // is never left unobserved.
    const found =
      mode === "reuse"
        ? await this.d.reuse.findLogo({ ...idea, free: tickers.then((t) => t.free) }, tweet.id)
        : undefined;
    const image = await this.pickImage(rule, mode, settings, idea, tweet, tweetPicture, check, tag, found?.image);
    return { image, reuse: found ? { queries: found.queries, borrowed: found.borrowed } : null };
  }

  private async pickImage(
    rule: ResolvedRule,
    mode: ImageMode,
    settings: LaunchSettings,
    idea: CoinIdea,
    tweet: TweetEvent,
    tweetPicture: ImageBytes | undefined,
    check: ImageCheck,
    tag: SpendTag,
    reused: ImageBytes | undefined,
  ): Promise<ImageBytes> {
    const { images, log } = this.d;
    const warn = (what: string, err: unknown) =>
      log.warn({ err: (err as Error).message, mode }, `${what}; falling back`);

    if (mode === "tweet") {
      if (tweetPicture) return tweetPicture;
    } else if (mode === "generate") {
      const timeout = settings.generateImageTimeoutMs;
      const parentImage = tweet.parent?.mediaUrls[0];
      try {
        const reference =
          tweetPicture ??
          (parentImage && tweet.mediaUrls.length === 0 ? await images.download(parentImage) : undefined);
        if (reference) return await images.remix(idea.imagePrompt, rule.pair.name, reference, tweet.id, timeout, tag);
      } catch (err) {
        warn("image remix failed", err);
      }
      try {
        return await images.generateFresh(idea.imagePrompt, rule.pair.name, tweet.id, timeout, tag);
      } catch (err) {
        warn("image generation failed", err);
      }
    } else if (mode === "reuse") {
      if (reused) return reused;
      if (settings.reuseMissPolicy === "skip") {
        throw new LaunchSkipped(`no proven gmgn.ai coin to borrow a logo from for "${idea.name}" ($${idea.ticker})`);
      }
    } else if (check.isAnimal && tweetPicture) {
      return tweetPicture;
    }

    // Speed first: a pre-generated image for the rule's keyword is used immediately.
    const cachedRule = rule.keyword ? await images.cached(rule.keyword) : undefined;
    if (cachedRule) return cachedRule;
    if (mode !== "generate" && idea.keyword && images.canGenerate) {
      const live = await images.cached(idea.keyword);
      if (live) return live;
      try {
        return await images.generate(idea.keyword, rule.pair.name, settings.liveImageTimeoutMs, tag);
      } catch (err) {
        warn(`live image generation for "${idea.keyword}" failed`, err);
      }
    }
    if (rule.fallbackImage) return images.fromFile(rule.fallbackImage);
    throw new Error(`no image available for rule ${rule.id}: set OPENAI_API_KEY, pre-generate, or add fallbackImage`);
  }

  private async pollIndexed(token: Address): Promise<void> {
    for (let i = 0; i < 10; i++) {
      if (await this.d.api.isAssetIndexed(token)) {
        this.d.log.info({ token }, "asset indexed on long.xyz");
        return;
      }
      await new Promise((r) => setTimeout(r, 6000));
    }
    this.d.log.warn({ token }, "asset not indexed after 60s (tx is confirmed; indexer may be slow)");
  }

  async walletBalance(): Promise<string> {
    const wei = await this.d.clients.publicClient.getBalance({ address: this.d.clients.account.address });
    return formatEther(wei);
  }
}
