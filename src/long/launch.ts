import { formatEther, type Address, type Hex } from "viem";
import type { Clients } from "./chain.js";
import type { LongApi, PreparedLaunch } from "./api.js";
import type { PrivySession } from "./privy.js";
import { pickTicker, type TickerReader } from "./factory.js";
import {
  clearsBar,
  LAUNCH_SCORE_MIN,
  NO_IMAGE,
  type CoinNamer,
  type CoinIdea,
  type ImageCheck,
  type PairSource,
  type Pairing,
} from "../brain/claude.js";
import type { ImageBytes, ImageService } from "../brain/images.js";
import type { LogoFinder, ReuseMatch } from "../brain/reuse.js";
import type { Pair } from "../config/pairs.js";
import type { ImageMode, ResolvedRule } from "../config/rules.js";
import { effectiveImageMode } from "../config/settings.js";
import type { ImageSource, ReuseMissPolicy } from "../dashboard/types.js";
import type { ParentFetcher } from "../feed/parent.js";
import type { TweetEvent } from "../feed/types.js";
import type { Logger } from "../logger.js";
import type { RefusalRecord } from "../store/state.js";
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
  /** The pair the coin launched against, and whether the rule, the namer, or the fallback chose it. */
  pair: Pair;
  pairSource: PairSource;
  /** The image mode the launch ran with, after the global override. */
  imageMode: ImageMode;
  imageSource: ImageBytes["source"];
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

/**
 * The judge scored its best idea below the bar. A kind of skip, so every caller that ignores skips ignores this
 * too, but it carries the idea so the refusal can be kept and reviewed. Thrown before any picture is made or
 * anything is uploaded: the naming call is the only credit spent. On a `reuse` rule the picture would have been
 * an existing coin's logo, which is a free search away, so `reuse` says which coin (or null when none qualified);
 * it is undefined on rules that draw their own picture.
 */
export class LaunchRefused extends LaunchSkipped {
  constructor(
    readonly idea: CoinIdea,
    /** The pair the idea was named against: the rule's, or the one picked for this post. */
    readonly pair: Pair,
    readonly threshold: number = LAUNCH_SCORE_MIN,
    readonly reuse?: ReuseMatch | null,
  ) {
    super(`not funny enough: ${idea.name} ($${idea.ticker}) scored ${idea.score}/10, needs ${threshold}`);
    this.name = "LaunchRefused";
  }
}

/**
 * A launch that died after the pair was settled, wrapping the cause with the same message. On a rule that picks
 * the pair per post, the record needs this to say which pair the launch was for.
 */
export class LaunchFailed extends Error {
  constructor(
    cause: Error,
    readonly pair: Pair,
  ) {
    super(cause.message, { cause });
    this.name = "LaunchFailed";
  }
}

/** The pair a failed launch was for: the settled one when the failure came after naming, else the rule's. */
export function failedPair(err: unknown, rule: ResolvedRule): Pair {
  return err instanceof LaunchFailed ? err.pair : rule.pair;
}

/** What the namer is told about the pair under this rule. */
export function pairingFor(rule: ResolvedRule): Pairing {
  return rule.autoPair
    ? { mode: "auto", choices: rule.pairChoices, fallback: rule.pair }
    : { mode: "fixed", pair: rule.pair };
}

/** The record a refusal leaves in state.json; the bot and the dry-launch script write the same one. */
export function refusalRecord(
  err: LaunchRefused,
  ctx: { tweet: TweetEvent; rule: ResolvedRule; model: string; dryRun: boolean; startedAt: Date; finishedAt: Date },
): RefusalRecord {
  const { idea } = err;
  return {
    tweetId: ctx.tweet.id,
    tweetUrl: ctx.tweet.url,
    handle: ctx.tweet.authorHandle,
    text: ctx.tweet.text,
    ruleId: ctx.rule.id,
    pairSymbol: err.pair.symbol,
    name: idea.name,
    ticker: idea.ticker,
    alternates: idea.alternates,
    keyword: idea.keyword,
    imagePrompt: idea.imagePrompt,
    verdict: { score: idea.score, joke: idea.joke, threshold: err.threshold, hook: idea.hook },
    model: ctx.model,
    dryRun: ctx.dryRun,
    startedAt: ctx.startedAt.toISOString(),
    finishedAt: ctx.finishedAt.toISOString(),
    elapsedMs: ctx.finishedAt.getTime() - ctx.startedAt.getTime(),
    ...(err.reuse !== undefined ? { reuse: err.reuse } : {}),
  };
}

function fill(template: string, tweet: TweetEvent): string {
  return template.replace(/\{handle\}/g, tweet.authorHandle).replace(/\{tweetUrl\}/g, tweet.url);
}

export class Launcher {
  constructor(private readonly d: LaunchDeps) {}

  async launch(tweet: TweetEvent, rule: ResolvedRule): Promise<LaunchResult> {
    const settled: { pair?: Pair } = {};
    try {
      return await this.run(tweet, rule, settled);
    } catch (err) {
      if (!settled.pair || err instanceof LaunchSkipped || !(err instanceof Error)) throw err;
      throw new LaunchFailed(err, settled.pair);
    }
  }

  /** The pipeline; `settled.pair` is filled in as soon as the pair is known so `launch` can label a failure. */
  private async run(tweet: TweetEvent, rule: ResolvedRule, settled: { pair?: Pair }): Promise<LaunchResult> {
    const t0 = Date.now();
    const timings: Record<string, number> = {};
    const mark = (k: string) => (timings[k] = Date.now() - t0);
    const { log } = this.d;
    const settings = this.d.settings();
    const mode = effectiveImageMode(rule, settings.imageSource);
    const wallet = this.d.clients.account.address;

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
            .then((p) => (p ? this.d.brain.inspectImage(p) : NO_IMAGE))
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
    const [named, token, check, tweetPicture] = await Promise.all([
      this.d.brain.coinIdea(tweet, pairingFor(rule), hint),
      this.d.privy.getAccessToken(),
      inspection,
      picture,
    ]);
    mark("think");
    // On an auto rule the pair is the namer's: the post's company, or the fallback when it found none.
    const { idea, pair, pairSource } = named;
    settled.pair = pair;
    log.info(
      {
        idea,
        pair: pair.symbol,
        pairSource,
        pick: named.pick,
        check,
        image: firstImage,
        parent: tweet.parent?.url,
        imageMode: mode,
      },
      "coin idea",
    );

    // The judge's verdict ends the launch here when the joke is not funny enough for this rule: nothing below this
    // line runs, so a refusal spends the naming call (and the picture check a rule may have asked for) and nothing
    // more. A rule with `minScore: 0` is never refused; the score is still on the record. A reuse rule's picture
    // is an existing coin's logo, named by a gmgn search that costs no credits, so the record says which one it
    // would have copied.
    if (!clearsBar(idea, rule.minScore)) {
      const reuse = mode === "reuse" ? ((await this.d.reuse.findMatch(idea, tweet.id)) ?? null) : undefined;
      throw new LaunchRefused(idea, pair, rule.minScore, reuse);
    }

    // 3. Pick the image and the ticker in parallel.
    const [image, picked] = await Promise.all([
      this.chooseImage(rule, pair, mode, settings, idea, tweet, tweetPicture, check),
      pickTicker(this.d.factory, idea.ticker, idea.alternates),
    ]);
    mark("image+ticker");
    log.info({ ticker: picked.ticker, tried: picked.tried, imageSource: image.source }, "ticker and image chosen");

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
        ticker: picked.ticker,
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
      ticker: picked.ticker,
      pairSymbol: pair.symbol,
      numeraire: pair.address as Address,
      idea,
      pair,
      pairSource,
      imageMode: mode,
      imageSource: image.source,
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
        throw new Error(`Ticker ${picked.ticker} was reserved between check and send: ${msg}`, { cause: err });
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
   *   reuse     the logo of the best-selling existing gmgn.ai coin with the same name; with the "skip" miss policy
   *             a miss ends the launch here instead of falling through
   * then the pre-generated keyword picture, an opportunistic keyword generation (not for `generate`, which
   * already tried), and finally the rule's fallback file.
   */
  private async chooseImage(
    rule: ResolvedRule,
    pair: Pair,
    mode: ImageMode,
    settings: LaunchSettings,
    idea: CoinIdea,
    tweet: TweetEvent,
    tweetPicture: ImageBytes | undefined,
    check: ImageCheck,
  ): Promise<ImageBytes> {
    const { images, reuse, log } = this.d;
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
        if (reference) return await images.remix(idea.imagePrompt, pair.name, reference, tweet.id, timeout);
      } catch (err) {
        warn("image remix failed", err);
      }
      try {
        return await images.generateFresh(idea.imagePrompt, pair.name, tweet.id, timeout);
      } catch (err) {
        warn("image generation failed", err);
      }
    } else if (mode === "reuse") {
      const reused = await reuse.findLogo(idea, tweet.id);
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
        return await images.generate(idea.keyword, pair.name, settings.liveImageTimeoutMs);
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
