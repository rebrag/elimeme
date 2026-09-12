import { formatEther, type Address, type Hex } from "viem";
import type { Clients } from "./chain.js";
import type { LongApi, PreparedLaunch } from "./api.js";
import type { PrivySession } from "./privy.js";
import { pickTicker, type TickerReader } from "./factory.js";
import type { CoinNamer, CoinIdea } from "../brain/claude.js";
import type { ImageBytes, ImageService } from "../brain/images.js";
import type { ResolvedRule } from "../config/rules.js";
import type { TweetEvent } from "../feed/types.js";
import type { Logger } from "../logger.js";
import { ROBINHOOD_EXPLORER_URL } from "./constants.js";

export interface LaunchDeps {
  clients: Clients;
  api: LongApi;
  privy: PrivySession;
  factory: TickerReader;
  brain: CoinNamer;
  images: ImageService;
  log: Logger;
  live: boolean;
  liveImageTimeoutMs: number;
}

export interface LaunchResult {
  dryRun: boolean;
  name: string;
  ticker: string;
  pairSymbol: string;
  numeraire: Address;
  idea: CoinIdea;
  imageSource: ImageBytes["source"];
  imageCid: string;
  metadataCid: string;
  prepared: PreparedLaunch;
  txHash: Hex | null;
  tokenAddress: Address;
  timings: Record<string, number>;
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
    const pair = rule.pair;
    const wallet = this.d.clients.account.address;

    // 1. Think, authenticate, and check the tweet image concurrently.
    const firstImage = tweet.mediaUrls[0];
    const [idea, token, animal] = await Promise.all([
      this.d.brain.coinIdea(tweet, pair, rule.keyword),
      this.d.privy.getAccessToken(),
      firstImage
        ? this.d.brain.isAnimal(firstImage).catch(() => ({ isAnimal: false, animal: null }))
        : Promise.resolve({ isAnimal: false, animal: null }),
    ]);
    mark("think");
    log.info({ idea, animal, image: firstImage }, "coin idea");

    // 2. Pick the image and the ticker in parallel.
    const [image, picked] = await Promise.all([
      this.chooseImage(rule, idea, animal.isAnimal ? firstImage : undefined),
      pickTicker(this.d.factory, idea.ticker, idea.alternates),
    ]);
    mark("image+ticker");
    log.info({ ticker: picked.ticker, tried: picked.tried, imageSource: image.source }, "ticker and image chosen");

    // 3. IPFS uploads (sequential: metadata needs the image CID).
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

    // 4. Backend prepares the launch calldata (pair == numeraire).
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
      imageSource: image.source,
      imageCid,
      metadataCid,
      prepared,
      tokenAddress: prepared.expectedAsset,
      timings,
    };

    if (!this.d.live) {
      log.warn({ ...base, calldataBytes: (prepared.data.length - 2) / 2 }, "DRY RUN: would send launch tx");
      return { ...base, dryRun: true, txHash: null };
    }

    // 5. Send it.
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

  private async chooseImage(rule: ResolvedRule, idea: CoinIdea, animalUrl: string | undefined): Promise<ImageBytes> {
    const { images, log } = this.d;
    if (animalUrl) {
      try {
        return await images.download(animalUrl);
      } catch (err) {
        log.warn({ err: (err as Error).message }, "tweet image download failed; falling back");
      }
    }
    // Speed first: a pre-generated image for the rule's keyword is used immediately.
    // Live generation only happens when nothing is cached (it takes ~15s on gpt-image-1).
    const cachedRule = rule.keyword ? await images.cached(rule.keyword) : undefined;
    if (cachedRule) return cachedRule;
    if (idea.keyword && images.canGenerate) {
      const live = await images.cached(idea.keyword);
      if (live) return live;
      try {
        return await images.generate(idea.keyword, rule.pair.name, this.d.liveImageTimeoutMs);
      } catch (err) {
        log.warn({ err: (err as Error).message, keyword: idea.keyword }, "live image generation failed; falling back");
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
