import { erc20Abi, getAddress, type Address, type Hex, type PublicClient } from "viem";
import type { Pair } from "../config/pairs.js";
import type { Logger } from "../logger.js";
import { LAUNCH_FACTORY_ADDRESS, LAUNCH_METADATA_EVENT } from "../long/constants.js";
import type { ChainLaunch, ChainLaunchLog, DashboardStore } from "./store.js";

/**
 * Every coin the hot wallet launched through long.xyz's factory, read from the chain instead of the bot's log, so
 * a launch sent with the same key from anywhere else (j7tracker, the long.xyz app, a script) still gets a card.
 *
 * The factory's `LaunchMetadata` event carries the launching wallet as an indexed topic, so one filtered
 * `eth_getLogs` finds exactly this wallet's launches, with their pair, name and ticker. The scan resumes from the
 * last block it covered, kept in the dashboard store; the first one reads the whole chain in a single call on the
 * public RPC (about 0.1 s in Sept 2026), and a range the RPC refuses is split until it answers.
 *
 * Robinhood Chain's sequencer does not reorganise blocks, so the scan reads up to the latest block rather than
 * waiting for L1 finality: a launch should show up within one scan interval.
 */

export interface ChainLaunchDeps {
  publicClient: PublicClient;
  wallet: Address;
  store: DashboardStore;
  pairs: Pair[];
  log: Logger;
  factory?: Address;
}

/** How often a plain read looks for new launches; the Refresh button looks at once. */
export const CHAIN_SCAN_INTERVAL_MS = 30_000;
/** A range this small that the RPC still refuses is an RPC failure, not a range limit. */
const MIN_SPLIT_BLOCKS = 1_000n;
const BLOCK_LOOKUP_CONCURRENCY = 4;

export class ChainLaunchScanner {
  private syncing: Promise<void> | undefined;
  private lastScanAt = 0;
  private lastError: string | null = null;

  constructor(private readonly d: ChainLaunchDeps) {}

  /** The last scan's failure, if it failed; the launches found before it are still served. */
  get error(): string | null {
    return this.lastError;
  }

  /**
   * The wallet's launches found so far, oldest first. A scan is due once per interval, or at once under
   * `revalidate`; with nothing found yet the call waits for it (there is nothing else to show), otherwise it runs
   * in the background. A failed scan is logged and leaves what was found before, and is not retried before the
   * interval is up, so the page's polling never waits on a failing RPC more than once per interval.
   */
  async launches(mode: "serve" | "revalidate" = "serve"): Promise<ChainLaunch[]> {
    const due = mode === "revalidate" || Date.now() - this.lastScanAt >= CHAIN_SCAN_INTERVAL_MS;
    if (due) {
      const scan = this.sync();
      if (!this.current()) await scan;
    }
    return this.current()?.launches ?? [];
  }

  /** Scans from where the last scan stopped up to the latest block; concurrent callers share one scan. */
  sync(): Promise<void> {
    this.syncing ??= this.scan()
      .then(
        () => {
          this.lastError = null;
        },
        (err: unknown) => {
          this.lastError = err instanceof Error ? err.message : String(err);
          this.d.log.warn({ err: this.lastError }, "on-chain launch scan failed");
        },
      )
      .finally(() => {
        this.lastScanAt = Date.now();
        this.syncing = undefined;
      });
    return this.syncing;
  }

  /** The stored log, if it was kept for this wallet. */
  private current(): ChainLaunchLog | null {
    const log = this.d.store.chainLaunches;
    return log && log.creator.toLowerCase() === this.d.wallet.toLowerCase() ? log : null;
  }

  private async scan(): Promise<void> {
    const previous = this.current();
    const head = await this.d.publicClient.getBlockNumber();
    const from = previous ? BigInt(previous.scannedTo) + 1n : 0n;
    if (from > head) return;

    const known = new Set(previous?.launches.map((l) => l.token.toLowerCase()));
    const found = (await this.logsBetween(from, head)).filter((l) => !known.has(l.token.toLowerCase()));
    const times = await this.blockTimes([...new Set(found.map((l) => l.blockNumber))]);
    const numeraires = await this.numeraires([...new Set(found.map((l) => l.numeraire.toLowerCase()))]);

    const launches: ChainLaunch[] = found.map((l) => ({
      token: l.token,
      txHash: l.txHash,
      blockNumber: l.blockNumber.toString(),
      launchedAt: times.get(l.blockNumber) as string,
      name: l.name,
      ticker: l.ticker,
      numeraire: numeraires.get(l.numeraire.toLowerCase()) as ChainLaunch["numeraire"],
    }));
    if (launches.length > 0) {
      this.d.log.info(
        { count: launches.length, tickers: launches.map((l) => l.ticker), from: from.toString(), to: head.toString() },
        "found launches on chain",
      );
    }
    this.d.store.setChainLaunches({
      creator: this.d.wallet,
      scannedTo: head.toString(),
      launches: [...(previous?.launches ?? []), ...launches],
    });
  }

  /** The wallet's `LaunchMetadata` events in [from, to], oldest first, halving any range the RPC refuses. */
  private async logsBetween(from: bigint, to: bigint): Promise<RawLaunch[]> {
    try {
      const logs = await this.d.publicClient.getLogs({
        address: this.d.factory ?? LAUNCH_FACTORY_ADDRESS,
        event: LAUNCH_METADATA_EVENT,
        args: { creator: this.d.wallet },
        fromBlock: from,
        toBlock: to,
        strict: true,
      });
      return logs.map((l) => ({
        token: getAddress(l.args.asset),
        txHash: l.transactionHash,
        blockNumber: l.blockNumber,
        numeraire: getAddress(l.args.meta.numeraire),
        name: l.args.meta.name,
        ticker: l.args.meta.symbol,
      }));
    } catch (err) {
      if (to - from < MIN_SPLIT_BLOCKS) throw err;
      const mid = from + (to - from) / 2n;
      return [...(await this.logsBetween(from, mid)), ...(await this.logsBetween(mid + 1n, to))];
    }
  }

  private async blockTimes(blocks: bigint[]): Promise<Map<bigint, string>> {
    const out = new Map<bigint, string>();
    for (let i = 0; i < blocks.length; i += BLOCK_LOOKUP_CONCURRENCY) {
      const batch = blocks.slice(i, i + BLOCK_LOOKUP_CONCURRENCY);
      const found = await Promise.all(batch.map((b) => this.d.publicClient.getBlock({ blockNumber: b })));
      found.forEach((block, j) => out.set(batch[j] as bigint, new Date(Number(block.timestamp) * 1000).toISOString()));
    }
    return out;
  }

  /**
   * Symbol, name and decimals for each pair token: from the pairs file, else from the token contract, for a pair
   * long.xyz added after the file was extracted.
   */
  private async numeraires(addresses: string[]): Promise<Map<string, ChainLaunch["numeraire"]>> {
    const out = new Map<string, ChainLaunch["numeraire"]>();
    const unknown: Address[] = [];
    for (const a of addresses) {
      const pair = this.d.pairs.find((p) => p.address.toLowerCase() === a);
      if (pair) {
        out.set(a, { address: getAddress(a), symbol: pair.symbol, name: pair.name, decimals: pair.decimals });
      } else {
        unknown.push(getAddress(a));
      }
    }
    if (unknown.length === 0) return out;
    const results = await this.d.publicClient.multicall({
      contracts: unknown.flatMap((address) => [
        { address, abi: erc20Abi, functionName: "symbol" as const },
        { address, abi: erc20Abi, functionName: "name" as const },
        { address, abi: erc20Abi, functionName: "decimals" as const },
      ]),
      allowFailure: true,
    });
    unknown.forEach((address, i) => {
      const [symbol, name, decimals] = results
        .slice(i * 3, i * 3 + 3)
        .map((r) => (r.status === "success" ? r.result : null));
      const sym = typeof symbol === "string" && symbol ? symbol : `${address.slice(0, 6)}…`;
      out.set(address.toLowerCase(), {
        address,
        symbol: sym,
        name: typeof name === "string" && name ? name : sym,
        decimals: typeof decimals === "number" ? decimals : 18,
      });
    });
    return out;
  }
}

interface RawLaunch {
  token: Address;
  txHash: Hex;
  blockNumber: bigint;
  numeraire: Address;
  name: string;
  ticker: string;
}
