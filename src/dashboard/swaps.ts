import { randomUUID } from "node:crypto";
import { BaseError, getAddress, isAddress, type Account, type PublicClient } from "viem";
import type { Logger } from "../logger.js";
import type { LongApi } from "../long/api.js";
import type { Clients } from "../long/chain.js";
import { RELAY_API_URL, ROBINHOOD_CHAIN_ID } from "../long/constants.js";
import { ERC20_ABI } from "../long/fees.js";
import { NATIVE_TOKEN, planSwap, UnsupportedQuoteError, type SwapPlan, type SwapTx } from "../long/swaps.js";
import { gasWeiOf } from "./pnl.js";
import type { KnownAsset, PortfolioService } from "./service.js";
import type { DashboardStore } from "./store.js";
import { TxQueue } from "./txqueue.js";
import type { SwapQuoteView, SwapRecord, SwapRequest } from "./types.js";

export type SwapErrorStatus = 400 | 404 | 409 | 422 | 502;

export class SwapError extends Error {
  constructor(
    message: string,
    readonly status: SwapErrorStatus,
    readonly code: string,
    readonly swap?: SwapRecord,
  ) {
    super(message);
    this.name = "SwapError";
  }
}

export interface SwapDeps {
  publicClient: PublicClient;
  walletClient: Clients["walletClient"];
  account: Account;
  api: LongApi;
  store: DashboardStore;
  portfolio: PortfolioService;
  log: Logger;
  /** Shared with every other sender on this wallet so nonces never race; a private one is used when omitted. */
  queue?: TxQueue;
  confirmTimeoutMs?: number;
  /** A pending swap older than this with no job running here is re-checked against the chain on read. */
  recheckAfterMs?: number;
  /** How long to wait for Relay to acknowledge a fill before trusting the on-chain receipt alone. */
  relayStatusTimeoutMs?: number;
  relayPollMs?: number;
  relayApiUrl?: string;
  fetchImpl?: typeof fetch;
  /** Tolerances tried in turn, above the requested one, when a router quotes more than the pool pays. */
  slippageLadderBps?: number[];
}

export const DEFAULT_SLIPPAGE_BPS = 100;
const MAX_SLIPPAGE_BPS = 5000;
/** 1% is the app's default; 5% is as far as an automatic retry goes without being asked. */
export const DEFAULT_SLIPPAGE_LADDER_BPS = [100, 200, 300, 500];

/** Routers reject their own swap when the pool returns less than the quote's floor; each names it differently. */
export function isSlippageRevert(err: unknown): boolean {
  const text =
    err instanceof BaseError
      ? `${err.shortMessage} ${err.details}`
      : String((err as Error | undefined)?.message ?? err);
  return /return amount is not enough|too little received|insufficient_output_amount|insufficient output|slippage|min(imum)? ?(amount|return|out)/i.test(
    text,
  );
}

function friendly(err: unknown, ladder: number[]): string {
  if (isSlippageRevert(err)) {
    const max = Math.max(...ladder) / 100;
    return `The pool pays less than the router quotes, even ${max}% below the quote. Try again later or once the pool has more liquidity.`;
  }
  return shortMessage(err);
}

type Receipt = Awaited<ReturnType<PublicClient["getTransactionReceipt"]>>;

function shortMessage(err: unknown): string {
  if (err instanceof BaseError) return err.shortMessage;
  return err instanceof Error ? err.message : String(err);
}

interface Resolved {
  asset: KnownAsset;
  amount: bigint;
  slippageBps: number;
}

/**
 * Sells what the hot wallet holds from launches and fee claims for ETH, the coin that pays for launches.
 * A request returns as soon as its record exists; the quote, the approval, the swap and the confirmation run
 * one wallet at a time in the background and are visible through the record.
 */
export class SwapService {
  private readonly queue: TxQueue;
  private readonly confirmTimeoutMs: number;
  private readonly recheckAfterMs: number;
  private readonly relayStatusTimeoutMs: number;
  private readonly relayPollMs: number;
  private readonly relayApiUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly slippageLadderBps: number[];
  /** Swaps this process is currently driving; anything else that is pending was orphaned by a restart. */
  private readonly running = new Set<string>();

  constructor(private readonly d: SwapDeps) {
    this.queue = d.queue ?? new TxQueue();
    this.confirmTimeoutMs = d.confirmTimeoutMs ?? 120_000;
    this.recheckAfterMs = d.recheckAfterMs ?? 120_000;
    this.relayStatusTimeoutMs = d.relayStatusTimeoutMs ?? 30_000;
    this.relayPollMs = d.relayPollMs ?? 2000;
    this.relayApiUrl = d.relayApiUrl ?? RELAY_API_URL;
    this.fetchImpl = d.fetchImpl ?? fetch;
    this.slippageLadderBps = d.slippageLadderBps ?? DEFAULT_SLIPPAGE_LADDER_BPS;
  }

  async list(): Promise<SwapRecord[]> {
    return Promise.all(this.d.store.swaps.map((s) => this.reconcile(s)));
  }

  async get(id: string): Promise<SwapRecord | undefined> {
    const record = this.d.store.findSwap(id);
    return record ? this.reconcile(record) : undefined;
  }

  /** A fresh quote for selling the asset; nothing is sent. */
  async quote(input: SwapRequest): Promise<SwapQuoteView> {
    const r = await this.resolve(input);
    const plan = await this.fetchPlan(r);
    return {
      tokenAddress: r.asset.address,
      symbol: r.asset.symbol,
      decimals: r.asset.decimals,
      kind: r.asset.kind,
      amountIn: r.amount.toString(),
      amountOutWei: plan.amountOut.toString(),
      minOutWei: plan.minAmountOut.toString(),
      provider: plan.provider,
      slippageBps: r.slippageBps,
      priceImpactPct: plan.priceImpactPct,
      needsApproval: plan.txs.some((t) => t.kind === "approve"),
      quotedAt: new Date().toISOString(),
    };
  }

  async start(input: SwapRequest): Promise<SwapRecord> {
    const r = await this.resolve(input);
    const pending = this.d.store.pendingSwapFor(r.asset.address);
    if (pending) {
      const current = await this.reconcile(pending);
      if (current.status === "pending") {
        throw new SwapError(`A sale of ${r.asset.symbol} is already in progress`, 409, "swap_pending", current);
      }
    }
    const record = this.d.store.upsertSwap({
      id: randomUUID(),
      tokenAddress: r.asset.address,
      symbol: r.asset.symbol,
      decimals: r.asset.decimals,
      kind: r.asset.kind,
      status: "pending",
      step: "queued",
      provider: null,
      slippageBps: r.slippageBps,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      amountIn: r.amount.toString(),
      expectedOutWei: null,
      minOutWei: null,
      receivedWei: null,
      approveTxHash: null,
      txHash: null,
      gasWei: null,
      error: null,
    });
    this.running.add(record.id);
    void this.queue.run(() => this.execute(record, r.slippageBps)).finally(() => this.running.delete(record.id));
    return record;
  }

  private async resolve(input: SwapRequest): Promise<Resolved> {
    if (typeof input.token !== "string" || !isAddress(input.token)) {
      throw new SwapError("Invalid token address", 400, "invalid_address");
    }
    const token = getAddress(input.token);
    const asset = (await this.d.portfolio.knownAssets()).get(token.toLowerCase());
    if (!asset) throw new SwapError("Only tokens from the bot's launches can be sold here", 404, "unknown_asset");

    let slippageBps = DEFAULT_SLIPPAGE_BPS;
    if (input.slippageBps !== undefined) {
      if (!Number.isInteger(input.slippageBps) || input.slippageBps < 1 || input.slippageBps > MAX_SLIPPAGE_BPS) {
        throw new SwapError(`slippageBps must be an integer from 1 to ${MAX_SLIPPAGE_BPS}`, 400, "invalid_slippage");
      }
      slippageBps = input.slippageBps;
    }

    let balance: bigint;
    try {
      balance = await this.d.publicClient.readContract({
        address: asset.address,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [this.d.account.address],
      });
    } catch (err) {
      throw new SwapError(`Could not read the ${asset.symbol} balance: ${shortMessage(err)}`, 502, "rpc_error");
    }
    if (balance === 0n) throw new SwapError(`The wallet holds no ${asset.symbol}`, 422, "nothing_to_sell");

    let amount = balance;
    if (input.amount !== undefined) {
      if (typeof input.amount !== "string" || !/^\d+$/.test(input.amount) || BigInt(input.amount) === 0n) {
        throw new SwapError("amount must be a positive integer string in raw units", 400, "invalid_amount");
      }
      amount = BigInt(input.amount);
      if (amount > balance) {
        throw new SwapError(`The wallet holds less ${asset.symbol} than that`, 422, "insufficient_balance");
      }
    }
    return { asset, amount, slippageBps };
  }

  private async fetchPlan(r: Resolved): Promise<SwapPlan> {
    let quote;
    try {
      quote = await this.d.api.bestSwapQuote({
        chainId: ROBINHOOD_CHAIN_ID,
        tokenIn: r.asset.address,
        tokenOut: NATIVE_TOKEN,
        amount: r.amount.toString(),
        user: this.d.account.address,
        slippageBps: r.slippageBps,
      });
    } catch (err) {
      throw new SwapError(`No quote for ${r.asset.symbol}: ${shortMessage(err)}`, 502, "quote_failed");
    }
    try {
      return planSwap(quote);
    } catch (err) {
      if (err instanceof UnsupportedQuoteError) throw new SwapError(err.message, 422, "quote_unsupported");
      throw err;
    }
  }

  private update(record: SwapRecord, patch: Partial<SwapRecord>): SwapRecord {
    return this.d.store.upsertSwap({ ...record, ...patch });
  }

  /**
   * Runs on the wallet queue: quote again (quotes are short-lived), send the approval if one is needed, simulate
   * the swap, and send it. Routers sometimes quote more than a Doppler pool really pays, and then reject their own
   * transaction for slipping past the tolerance; such a swap is re-quoted with the next wider tolerance from the
   * ladder before giving up, and the tolerance that went through is kept on the record.
   */
  private async execute(initial: SwapRecord, slippageBps: number): Promise<void> {
    let rec = this.update(initial, { step: "quoting" });
    const { log, publicClient, account } = this.d;
    try {
      const asset: KnownAsset = {
        address: rec.tokenAddress,
        symbol: rec.symbol,
        decimals: rec.decimals,
        kind: rec.kind,
      };
      const ladder = [slippageBps, ...this.slippageLadderBps.filter((bps) => bps > slippageBps)];
      let gas = 0n;
      let plan: SwapPlan | undefined;
      let swapTx: SwapTx | undefined;
      for (const [i, bps] of ladder.entries()) {
        rec = this.update(rec, { step: "quoting", slippageBps: bps });
        plan = await this.fetchPlan({ asset, amount: BigInt(rec.amountIn), slippageBps: bps });
        rec = this.update(rec, {
          provider: plan.provider,
          expectedOutWei: plan.amountOut.toString(),
          minOutWei: plan.minAmountOut.toString(),
        });
        log.info(
          { id: rec.id, symbol: rec.symbol, provider: plan.provider, slippageBps: bps, out: rec.expectedOutWei },
          "swap quoted",
        );
        for (const t of plan.txs.filter((t) => t.kind === "approve")) {
          rec = this.update(rec, { step: "approving" });
          const sent = await this.send(rec, t);
          rec = sent.rec;
          gas += this.recordReceipt(sent.receipt);
          rec = this.update(rec, { gasWei: gas.toString() });
          if (sent.receipt.status !== "success") throw new Error("The approve transaction reverted");
        }
        swapTx = plan.txs.find((t) => t.kind === "swap");
        if (!swapTx) throw new Error("The quote had no swap transaction");
        try {
          await publicClient.estimateGas({ account, to: swapTx.to, data: swapTx.data, value: swapTx.value });
          break;
        } catch (err) {
          const next = ladder[i + 1];
          if (next === undefined || !isSlippageRevert(err)) throw err;
          log.warn(
            { id: rec.id, symbol: rec.symbol, slippageBps: bps, next, err: shortMessage(err) },
            "router pays less than it quoted; widening slippage",
          );
        }
      }
      if (!plan || !swapTx) throw new Error("No quote to send");

      rec = this.update(rec, { step: "swapping" });
      const sent = await this.send(rec, swapTx);
      rec = sent.rec;
      const swapReceipt = sent.receipt;
      gas += this.recordReceipt(swapReceipt);
      rec = this.update(rec, { gasWei: gas.toString() });
      if (swapReceipt.status !== "success") throw new Error("The swap transaction reverted");

      const received = await this.measureReceived(swapReceipt);
      if (plan.provider === "relay" && plan.requestId) {
        await this.confirmRelay(plan.requestId, received);
      }
      rec = this.update(rec, {
        status: "confirmed",
        step: "done",
        finishedAt: new Date().toISOString(),
        receivedWei: received === null ? null : received.toString(),
      });
      log.info({ id: rec.id, symbol: rec.symbol, txHash: rec.txHash, receivedWei: rec.receivedWei }, "swap confirmed");
    } catch (err) {
      const error = err instanceof SwapError ? err.message : friendly(err, this.slippageLadderBps);
      rec = this.update(rec, { status: "failed", finishedAt: new Date().toISOString(), error });
      log.warn({ id: rec.id, symbol: rec.symbol, step: rec.step, err: error }, "swap failed");
    } finally {
      this.d.portfolio.invalidate();
    }
  }

  /** Broadcasts one transaction from the hot wallet, records its hash on the swap, and waits for the receipt. */
  private async send(rec: SwapRecord, t: SwapTx): Promise<{ rec: SwapRecord; receipt: Receipt }> {
    const { log, publicClient, walletClient, account } = this.d;
    // No gas override: letting the node estimate also simulates the call, so a stale quote fails before broadcast.
    const hash = await walletClient.sendTransaction({ account, to: t.to, data: t.data, value: t.value });
    rec = this.update(rec, t.kind === "approve" ? { approveTxHash: hash } : { txHash: hash });
    log.info({ id: rec.id, symbol: rec.symbol, kind: t.kind, txHash: hash }, "swap tx broadcast");
    const receipt = await publicClient.waitForTransactionReceipt({
      hash,
      confirmations: 1,
      timeout: this.confirmTimeoutMs,
    });
    return { rec, receipt };
  }

  private recordReceipt(receipt: Receipt): bigint {
    const gas = gasWeiOf(receipt);
    this.d.store.putReceipt(receipt.transactionHash, {
      gasUsed: receipt.gasUsed.toString(),
      effectiveGasPrice: receipt.effectiveGasPrice.toString(),
      gasWei: gas.toString(),
      status: receipt.status,
      blockNumber: receipt.blockNumber.toString(),
    });
    return gas;
  }

  /**
   * ETH the swap paid out: the wallet's balance change across the swap block with the gas added back. Only that
   * one transaction from this wallet is expected in the block, since sends are serialized here.
   */
  private async measureReceived(receipt: Receipt): Promise<bigint | null> {
    try {
      const address = this.d.account.address;
      const [before, after] = await Promise.all([
        this.d.publicClient.getBalance({ address, blockNumber: receipt.blockNumber - 1n }),
        this.d.publicClient.getBalance({ address, blockNumber: receipt.blockNumber }),
      ]);
      const received = after - before + gasWeiOf(receipt);
      return received >= 0n ? received : null;
    } catch (err) {
      this.d.log.warn({ err: shortMessage(err), txHash: receipt.transactionHash }, "could not measure ETH received");
      return null;
    }
  }

  /**
   * Relay fills same-chain swaps inside the user's transaction, so a successful receipt is the real confirmation;
   * its status endpoint is still asked so a refund or failure it knows about is not shown as a sale.
   */
  private async confirmRelay(requestId: string, received: bigint | null): Promise<void> {
    const deadline = Date.now() + this.relayStatusTimeoutMs;
    const url = `${this.relayApiUrl}/intents/status/v3?requestId=${encodeURIComponent(requestId)}`;
    let last = "unknown";
    while (Date.now() < deadline) {
      try {
        const res = await this.fetchImpl(url, { headers: { Accept: "application/json" } });
        const body = (await res.json()) as { status?: unknown };
        last = typeof body.status === "string" ? body.status : "unknown";
      } catch (err) {
        this.d.log.warn({ err: shortMessage(err), requestId }, "relay status check failed");
      }
      if (last === "success") return;
      if (last === "failure" || last === "refund") {
        if (received !== null && received > 0n) {
          this.d.log.warn(
            { requestId, last, received: received.toString() },
            "relay reports a failure but ETH arrived",
          );
          return;
        }
        throw new Error(`Relay reported the swap as ${last}`);
      }
      await new Promise((r) => setTimeout(r, this.relayPollMs));
    }
    this.d.log.warn({ requestId, last }, "relay never acknowledged the fill; trusting the receipt");
  }

  /** A pending record nobody is driving (the server restarted mid-swap) is settled from the chain, or failed. */
  private async reconcile(record: SwapRecord): Promise<SwapRecord> {
    if (record.status !== "pending" || this.running.has(record.id)) return record;
    if (Date.now() - Date.parse(record.startedAt) < this.recheckAfterMs) return record;
    if (!record.txHash) {
      return this.update(record, {
        status: "failed",
        finishedAt: new Date().toISOString(),
        error: "Interrupted before the swap was sent",
      });
    }
    try {
      const receipt = await this.d.publicClient.getTransactionReceipt({ hash: record.txHash });
      const gas = this.recordReceipt(receipt);
      const approveGas = record.approveTxHash ? this.d.store.getReceipt(record.approveTxHash)?.gasWei : undefined;
      const ok = receipt.status === "success";
      const settled = this.update(record, {
        status: ok ? "confirmed" : "failed",
        step: ok ? "done" : record.step,
        finishedAt: new Date().toISOString(),
        gasWei: (gas + (approveGas ? BigInt(approveGas) : 0n)).toString(),
        receivedWei: ok ? ((await this.measureReceived(receipt))?.toString() ?? null) : null,
        error: ok ? null : "Transaction reverted",
      });
      this.d.portfolio.invalidate();
      return settled;
    } catch {
      return record;
    }
  }
}
