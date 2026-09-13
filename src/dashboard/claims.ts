import { randomUUID } from "node:crypto";
import { BaseError, getAddress, isAddress, type Account, type Address, type Hex, type PublicClient } from "viem";
import type { Logger } from "../logger.js";
import type { LongApi } from "../long/api.js";
import type { Clients } from "../long/chain.js";
import {
  POOL_STATUS_LOCKED,
  POOL_STATUS_NAMES,
  PoolNotFoundError,
  readPoolShares,
  resolvePool,
  sendCollectFees,
  simulateCollectFees,
} from "../long/fees.js";
import { gasWeiOf } from "./pnl.js";
import type { PortfolioService } from "./service.js";
import type { DashboardStore } from "./store.js";
import type { ClaimRecord } from "./types.js";

export type ClaimErrorStatus = 404 | 409 | 422 | 502;

export class ClaimError extends Error {
  constructor(
    message: string,
    readonly status: ClaimErrorStatus,
    readonly code: string,
    readonly claim?: ClaimRecord,
  ) {
    super(message);
    this.name = "ClaimError";
  }
}

export interface ClaimDeps {
  publicClient: PublicClient;
  walletClient: Clients["walletClient"];
  account: Account;
  api: LongApi;
  store: DashboardStore;
  portfolio: PortfolioService;
  log: Logger;
  /** Delay before asking long.xyz to re-index the fee balances after a confirmed claim. */
  refreshDelayMs?: number;
  confirmTimeoutMs?: number;
  /** A pending claim older than this is re-checked against the chain on read. */
  recheckAfterMs?: number;
}

type Receipt = Awaited<ReturnType<PublicClient["getTransactionReceipt"]>>;

function shortMessage(err: unknown): string {
  if (err instanceof BaseError) return err.shortMessage;
  return err instanceof Error ? err.message : String(err);
}

/**
 * Sends creator-fee claims from the hot wallet. Requests return as soon as the transaction is broadcast; confirmation,
 * gas accounting and the long.xyz re-index run in the background and are visible through the claim record.
 */
export class ClaimService {
  private sending: Promise<unknown> = Promise.resolve();
  private readonly refreshDelayMs: number;
  private readonly confirmTimeoutMs: number;
  private readonly recheckAfterMs: number;

  constructor(private readonly d: ClaimDeps) {
    this.refreshDelayMs = d.refreshDelayMs ?? 3000;
    this.confirmTimeoutMs = d.confirmTimeoutMs ?? 120_000;
    this.recheckAfterMs = d.recheckAfterMs ?? 120_000;
  }

  list(): ClaimRecord[] {
    return this.d.store.claims;
  }

  async get(id: string): Promise<ClaimRecord | undefined> {
    const record = this.d.store.findClaim(id);
    if (!record) return undefined;
    if (record.status === "pending" && Date.now() - Date.parse(record.startedAt) > this.recheckAfterMs) {
      return this.reconcile(record);
    }
    return record;
  }

  async start(tokenAddress: string): Promise<ClaimRecord> {
    if (!isAddress(tokenAddress)) throw new ClaimError("Invalid token address", 404, "invalid_address");
    const token = getAddress(tokenAddress);
    const launch = await this.d.portfolio.findLaunch(token);
    if (!launch) throw new ClaimError("This token was not launched by the bot", 404, "unknown_token");

    const pending = this.d.store.pendingClaimFor(token);
    if (pending) {
      const current = await this.reconcile(pending);
      if (current.status === "pending") {
        throw new ClaimError("A claim for this token is already pending", 409, "claim_pending", current);
      }
    }

    let pool;
    try {
      pool = await resolvePool(this.d.publicClient, token);
    } catch (err) {
      if (err instanceof PoolNotFoundError) throw new ClaimError(err.message, 422, "pool_not_found");
      throw new ClaimError(`Could not read the pool: ${shortMessage(err)}`, 502, "rpc_error");
    }
    if (pool.status !== POOL_STATUS_LOCKED) {
      const name = POOL_STATUS_NAMES[pool.status] ?? String(pool.status);
      throw new ClaimError(`Fees can only be claimed while the pool is locked (it is ${name})`, 422, "pool_not_locked");
    }

    let shares: bigint;
    try {
      shares = await readPoolShares(this.d.publicClient, pool, this.d.account.address);
    } catch (err) {
      throw new ClaimError(`Could not read fee shares: ${shortMessage(err)}`, 502, "rpc_error");
    }
    if (shares === 0n) throw new ClaimError("This wallet has no share of the pool's fees", 422, "no_shares");

    let sim;
    try {
      sim = await simulateCollectFees(this.d.publicClient, pool, this.d.account);
    } catch (err) {
      throw new ClaimError(`Claim would revert: ${shortMessage(err)}`, 422, "simulation_failed");
    }
    if (sim.fees0 === 0n && sim.fees1 === 0n) throw new ClaimError("Nothing to claim yet", 422, "nothing_to_claim");

    const record = await this.enqueue(async () => {
      let txHash: Hex;
      try {
        txHash = await sendCollectFees(this.d.walletClient, pool);
      } catch (err) {
        throw new ClaimError(`Sending the claim failed: ${shortMessage(err)}`, 502, "send_failed");
      }
      const rec: ClaimRecord = {
        id: randomUUID(),
        tokenAddress: token,
        txHash,
        status: "pending",
        startedAt: new Date().toISOString(),
        finishedAt: null,
        expectedFees0: sim.fees0.toString(),
        expectedFees1: sim.fees1.toString(),
        currency0: pool.poolKey.currency0,
        currency1: pool.poolKey.currency1,
        gasWei: null,
        error: null,
      };
      this.d.store.upsertClaim(rec);
      this.d.log.info({ token, txHash, fees0: rec.expectedFees0, fees1: rec.expectedFees1 }, "claim broadcast");
      return rec;
    });
    void this.confirm(record);
    return record;
  }

  /** One transaction at a time so the wallet's nonces never race. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.sending.then(fn, fn);
    this.sending = run.catch(() => undefined);
    return run;
  }

  private async confirm(record: ClaimRecord): Promise<void> {
    if (!record.txHash) return;
    try {
      const receipt = await this.d.publicClient.waitForTransactionReceipt({
        hash: record.txHash,
        confirmations: 1,
        timeout: this.confirmTimeoutMs,
      });
      this.settle(record, receipt);
    } catch (err) {
      this.d.log.warn({ err: shortMessage(err), txHash: record.txHash }, "claim confirmation still pending");
      this.d.store.upsertClaim({ ...record, error: "Confirmation timed out; it is re-checked on the next refresh" });
    }
  }

  private async reconcile(record: ClaimRecord): Promise<ClaimRecord> {
    if (!record.txHash) return record;
    try {
      const receipt = await this.d.publicClient.getTransactionReceipt({ hash: record.txHash });
      return this.settle(record, receipt);
    } catch {
      return record;
    }
  }

  private settle(record: ClaimRecord, receipt: Receipt): ClaimRecord {
    const gas = gasWeiOf(receipt);
    this.d.store.putReceipt(receipt.transactionHash, {
      gasUsed: receipt.gasUsed.toString(),
      effectiveGasPrice: receipt.effectiveGasPrice.toString(),
      gasWei: gas.toString(),
      status: receipt.status,
      blockNumber: receipt.blockNumber.toString(),
    });
    const ok = receipt.status === "success";
    const settled = this.d.store.upsertClaim({
      ...record,
      status: ok ? "confirmed" : "failed",
      finishedAt: new Date().toISOString(),
      gasWei: gas.toString(),
      error: ok ? null : "Transaction reverted",
    });
    this.d.log.info({ token: record.tokenAddress, txHash: record.txHash, status: settled.status }, "claim settled");
    this.d.portfolio.invalidate(record.tokenAddress);
    if (ok) this.scheduleRefresh(record.tokenAddress);
    return settled;
  }

  private scheduleRefresh(token: Address): void {
    const timer = setTimeout(() => {
      this.d.api
        .refreshBuilderFees(token, this.d.account.address)
        .then(() => this.d.portfolio.invalidate(token))
        .catch((err: unknown) => this.d.log.warn({ err: shortMessage(err), token }, "long.xyz fee refresh failed"));
    }, this.refreshDelayMs);
    timer.unref();
  }
}
