import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address, PublicClient } from "viem";
import type { KnownAsset, PortfolioService } from "../src/dashboard/service.js";
import { DashboardStore } from "../src/dashboard/store.js";
import { SwapError, SwapService } from "../src/dashboard/swaps.js";
import { TxQueue } from "../src/dashboard/txqueue.js";
import type { LongApi } from "../src/long/api.js";
import type { Clients } from "../src/long/chain.js";
import type { BestQuote, BestQuoteRequest } from "../src/long/swaps.js";

const WALLET = "0xD4A2F1679EAC382f13068d2e0b47D37FFc94B13F" as Address;
const RIA = "0xd3913e4AcEd9a4f73cEdfB479Cefd3DB9af31E18" as Address;
const RBLX = "0xF0C4BF4C582cb3836e98394b1d4e7B7281101bE8" as Address;
const ROUTER = "0xc94135b63772b91d79d0a2daab2a8801f32359bd" as Address;

const assets = new Map<string, KnownAsset>([
  [RIA.toLowerCase(), { address: RIA, symbol: "RIA", decimals: 18, kind: "token" }],
  [RBLX.toLowerCase(), { address: RBLX, symbol: "RBLX", decimals: 18, kind: "numeraire" }],
]);

function rialtoQuote(amount: string, approval = true): BestQuote {
  return {
    provider: "rialto",
    rialto: {
      tx: { to: ROUTER, data: "0x7796", value: "0" },
      approvalRequired: approval,
      approval: approval ? { token: RIA, spender: ROUTER, amount, currentAllowance: "0" } : null,
      buyAmount: "3000",
      minBuyAmount: "2900",
      sellAmount: amount,
    },
    display: { amountOut: "3000", minAmountOut: "2900", totalImpactPercent: null },
  } as unknown as BestQuote;
}

function relayQuote(requestId: string): BestQuote {
  return {
    provider: "relay",
    relay: {
      requestId,
      steps: [
        {
          id: "swap",
          kind: "transaction",
          items: [{ status: "incomplete", data: { to: ROUTER, data: "0xf9e4", value: "0" } }],
        },
      ],
      details: {
        currencyOut: { amount: "5000", minimumAmount: "4900", amountUsd: null },
        totalImpact: { percent: 1.5 },
      },
    },
    display: { amountOut: "5000", minAmountOut: "4900", totalImpactPercent: 1.5 },
  } as unknown as BestQuote;
}

interface Chain {
  balances: Record<string, bigint>;
  receiptStatus: "success" | "reverted";
  /** Simulation outcome per swap attempt, in order; the last one repeats. `null` means it passes. */
  simulate: (Error | null)[];
  /** Native balance before and after the swap block. */
  ethBefore: bigint;
  ethAfter: bigint;
}

const stores: DashboardStore[] = [];

function harness(dir: string, chain: Partial<Chain> = {}, relayStatuses: string[] = ["success"]) {
  const c: Chain = {
    balances: { [RIA.toLowerCase()]: 1000n, [RBLX.toLowerCase()]: 0n },
    receiptStatus: "success",
    simulate: [null],
    ethBefore: 10_000n,
    ethAfter: 12_700n,
    ...chain,
  };
  const simulations = [...c.simulate];
  let nonce = 0;
  const sent: { to: string; data: string }[] = [];
  const publicClient = {
    readContract: vi.fn(({ address, functionName }: { address: string; functionName: string }) => {
      if (functionName === "balanceOf") return Promise.resolve(c.balances[address.toLowerCase()] ?? 0n);
      return Promise.reject(new Error(`unexpected ${functionName}`));
    }),
    waitForTransactionReceipt: vi.fn(({ hash }: { hash: string }) =>
      Promise.resolve({
        transactionHash: hash,
        status: c.receiptStatus,
        gasUsed: 100n,
        effectiveGasPrice: 3n,
        blockNumber: 50n,
      }),
    ),
    getTransactionReceipt: vi.fn(({ hash }: { hash: string }) =>
      Promise.resolve({
        transactionHash: hash,
        status: c.receiptStatus,
        gasUsed: 100n,
        effectiveGasPrice: 3n,
        blockNumber: 50n,
      }),
    ),
    estimateGas: vi.fn(() => {
      const outcome = simulations.length > 1 ? simulations.shift() : simulations[0];
      return outcome ? Promise.reject(outcome) : Promise.resolve(500_000n);
    }),
    getBalance: vi.fn(({ blockNumber }: { blockNumber: bigint }) =>
      Promise.resolve(blockNumber === 49n ? c.ethBefore : c.ethAfter),
    ),
  };
  const walletClient = {
    sendTransaction: vi.fn((tx: { to: string; data: string }) => {
      sent.push({ to: tx.to, data: tx.data });
      return Promise.resolve(`0x${String(++nonce).padStart(64, "0")}`);
    }),
  };
  const api = { bestSwapQuote: vi.fn((_req: BestQuoteRequest) => Promise.resolve(rialtoQuote("1000"))) };
  const portfolio = { knownAssets: vi.fn(() => Promise.resolve(assets)), invalidate: vi.fn() };
  const store = new DashboardStore(dir);
  stores.push(store);
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const statuses = [...relayStatuses];
  const fetchImpl = vi.fn(() =>
    Promise.resolve({ json: () => Promise.resolve({ status: statuses.length > 1 ? statuses.shift() : statuses[0] }) }),
  );
  const service = new SwapService({
    publicClient: publicClient as unknown as PublicClient,
    walletClient: walletClient as unknown as Clients["walletClient"],
    account: { address: WALLET, type: "local" } as never,
    api: api as unknown as LongApi,
    store,
    portfolio: portfolio as unknown as PortfolioService,
    log: log as never,
    recheckAfterMs: 0,
    relayPollMs: 0,
    relayStatusTimeoutMs: 50,
    fetchImpl: fetchImpl as unknown as typeof fetch,
  });
  return { service, store, publicClient, walletClient, api, portfolio, sent, fetchImpl, log };
}

async function settled(store: DashboardStore, id: string) {
  for (let i = 0; i < 50; i++) {
    const rec = store.findSwap(id);
    if (rec && rec.status !== "pending") return rec;
    await new Promise((r) => setTimeout(r, 2));
  }
  throw new Error("swap never settled");
}

describe("SwapService", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-swaps-"));
  });
  afterEach(async () => {
    await Promise.all(stores.splice(0).map((s) => s.flush()));
    await rm(dir, { recursive: true, force: true });
  });

  it("quotes the whole balance for ETH without sending anything", async () => {
    const h = harness(dir);
    await h.store.load();
    const q = await h.service.quote({ token: RIA });
    expect(q).toMatchObject({
      symbol: "RIA",
      amountIn: "1000",
      amountOutWei: "3000",
      minOutWei: "2900",
      provider: "rialto",
      slippageBps: 100,
    });
    expect(q.needsApproval).toBe(true);
    expect(h.api.bestSwapQuote).toHaveBeenCalledWith({
      chainId: 4663,
      tokenIn: RIA,
      tokenOut: "0x0000000000000000000000000000000000000000",
      amount: "1000",
      user: WALLET,
      slippageBps: 100,
    });
    expect(h.walletClient.sendTransaction).not.toHaveBeenCalled();
  });

  it("re-quotes on the queue, approves, swaps, records gas and the ETH received", async () => {
    const h = harness(dir);
    await h.store.load();
    const record = await h.service.start({ token: RIA, slippageBps: 50 });
    expect(record).toMatchObject({ status: "pending", step: "queued", amountIn: "1000", provider: null });
    const done = await settled(h.store, record.id);
    expect(done).toMatchObject({
      status: "confirmed",
      step: "done",
      provider: "rialto",
      slippageBps: 50,
      expectedOutWei: "3000",
      minOutWei: "2900",
      gasWei: "600",
      receivedWei: "3000",
      error: null,
    });
    expect(done.approveTxHash).not.toBeNull();
    expect(done.txHash).not.toBeNull();
    expect(h.sent.map((t) => t.to.toLowerCase())).toEqual([RIA.toLowerCase(), ROUTER.toLowerCase()]);
    expect(h.api.bestSwapQuote).toHaveBeenLastCalledWith(expect.objectContaining({ slippageBps: 50 }));
    expect(h.store.swapGasWei).toBe(600n);
    expect(h.store.getReceipt(done.txHash!)?.gasWei).toBe("300");
    expect(h.portfolio.invalidate).toHaveBeenCalled();
    expect(h.fetchImpl).not.toHaveBeenCalled();
  });

  it("asks Relay whether it filled and fails the swap on a refund", async () => {
    // Only gas left the wallet, so there is no on-chain payout to trust over Relay's verdict.
    const h = harness(dir, { ethBefore: 10_000n, ethAfter: 9_700n }, ["waiting", "refund"]);
    h.api.bestSwapQuote.mockResolvedValue(relayQuote("0xreq"));
    await h.store.load();
    const record = await h.service.start({ token: RIA });
    const done = await settled(h.store, record.id);
    expect(done.status).toBe("failed");
    expect(done.error).toMatch(/refund/);
    expect(h.fetchImpl).toHaveBeenCalledTimes(2);
    expect(String((h.fetchImpl.mock.calls[0] as unknown[])[0])).toContain("requestId=0xreq");
  });

  it("confirms a Relay swap once its status endpoint says success", async () => {
    const h = harness(dir, { ethBefore: 100n, ethAfter: 4800n }, ["pending", "success"]);
    h.api.bestSwapQuote.mockResolvedValue(relayQuote("0xreq"));
    await h.store.load();
    const done = await settled(h.store, (await h.service.start({ token: RIA })).id);
    expect(done).toMatchObject({ status: "confirmed", provider: "relay", receivedWei: "5000", gasWei: "300" });
    expect(h.sent).toHaveLength(1);
  });

  it("records a failed swap when the transaction reverts and keeps its gas", async () => {
    const h = harness(dir, { receiptStatus: "reverted" });
    h.api.bestSwapQuote.mockResolvedValue(rialtoQuote("1000", false));
    await h.store.load();
    const done = await settled(h.store, (await h.service.start({ token: RIA })).id);
    expect(done).toMatchObject({ status: "failed", step: "swapping", gasWei: "300" });
    expect(done.error).toMatch(/reverted/);
  });

  it("widens slippage step by step when the router pays less than it quoted", async () => {
    const slip = new Error("Execution reverted with reason: Return amount is not enough.");
    const h = harness(dir, { simulate: [slip, slip, null] });
    h.api.bestSwapQuote.mockResolvedValue(rialtoQuote("1000", false));
    await h.store.load();
    const done = await settled(h.store, (await h.service.start({ token: RIA })).id);
    expect(done).toMatchObject({ status: "confirmed", slippageBps: 300 });
    expect(h.api.bestSwapQuote.mock.calls.map(([req]) => req.slippageBps)).toEqual([100, 200, 300]);
    expect(h.publicClient.estimateGas).toHaveBeenCalledTimes(3);
    expect(h.sent).toHaveLength(1);
  });

  it("gives up past the top of the ladder with a plain explanation", async () => {
    const slip = new Error("Execution reverted with reason: Return amount is not enough.");
    const h = harness(dir, { simulate: [slip] });
    h.api.bestSwapQuote.mockResolvedValue(rialtoQuote("1000", false));
    await h.store.load();
    const done = await settled(h.store, (await h.service.start({ token: RIA })).id);
    expect(done.status).toBe("failed");
    expect(done.slippageBps).toBe(500);
    expect(done.error).toMatch(/pays less than the router quotes, even 5%/);
    expect(h.api.bestSwapQuote).toHaveBeenCalledTimes(4);
    expect(h.walletClient.sendTransaction).not.toHaveBeenCalled();
  });

  it("does not widen slippage for a revert that is not about the payout", async () => {
    const h = harness(dir, { simulate: [new Error("Execution reverted with reason: TRANSFER_FROM_FAILED")] });
    h.api.bestSwapQuote.mockResolvedValue(rialtoQuote("1000", false));
    await h.store.load();
    const done = await settled(h.store, (await h.service.start({ token: RIA })).id);
    expect(done.status).toBe("failed");
    expect(done.error).toMatch(/TRANSFER_FROM_FAILED/);
    expect(h.api.bestSwapQuote).toHaveBeenCalledTimes(1);
  });

  it("marks the swap failed when no quote is available", async () => {
    const h = harness(dir);
    h.api.bestSwapQuote.mockRejectedValue(new Error("No swap quote is currently available"));
    await h.store.load();
    await expect(h.service.quote({ token: RIA })).rejects.toMatchObject({ status: 502, code: "quote_failed" });
    const done = await settled(h.store, (await h.service.start({ token: RIA })).id);
    expect(done.status).toBe("failed");
    expect(done.error).toMatch(/No quote for RIA/);
    expect(h.walletClient.sendTransaction).not.toHaveBeenCalled();
  });

  it("validates the request before touching the chain", async () => {
    const h = harness(dir);
    await h.store.load();
    const fails = async (req: Parameters<SwapService["start"]>[0], status: number, code: string) => {
      await expect(h.service.start(req)).rejects.toMatchObject({ status, code });
    };
    await fails({ token: "nope" }, 400, "invalid_address");
    await fails({ token: "0x0000000000000000000000000000000000000001" }, 404, "unknown_asset");
    await fails({ token: RBLX }, 422, "nothing_to_sell");
    await fails({ token: RIA, amount: "0" }, 400, "invalid_amount");
    await fails({ token: RIA, amount: "1001" }, 422, "insufficient_balance");
    await fails({ token: RIA, slippageBps: 0 }, 400, "invalid_slippage");
    await fails({ token: RIA, slippageBps: 1.5 }, 400, "invalid_slippage");
    expect(h.walletClient.sendTransaction).not.toHaveBeenCalled();
  });

  it("refuses a second sale of the same asset while one is pending", async () => {
    const h = harness(dir);
    await h.store.load();
    let release!: () => void;
    h.walletClient.sendTransaction.mockImplementationOnce(
      () => new Promise((r) => (release = () => r("0x" + "1".repeat(64)))),
    );
    const first = await h.service.start({ token: RIA });
    await new Promise((r) => setTimeout(r, 5));
    await expect(h.service.start({ token: RIA })).rejects.toSatisfy(
      (err: unknown) => err instanceof SwapError && err.code === "swap_pending" && err.swap?.id === first.id,
    );
    release();
    await settled(h.store, first.id);
  });

  it("sells a partial amount when one is given", async () => {
    const h = harness(dir);
    await h.store.load();
    const done = await settled(h.store, (await h.service.start({ token: RIA, amount: "400" })).id);
    expect(done.amountIn).toBe("400");
    expect(h.api.bestSwapQuote).toHaveBeenCalledWith(expect.objectContaining({ amount: "400" }));
  });

  it("settles orphaned pending swaps from the chain on read", async () => {
    const h = harness(dir);
    await h.store.load();
    const old = new Date(Date.now() - 10_000).toISOString();
    h.store.upsertSwap({
      id: "orphan-sent",
      tokenAddress: RIA,
      symbol: "RIA",
      decimals: 18,
      kind: "token",
      status: "pending",
      step: "swapping",
      provider: "rialto",
      slippageBps: 100,
      startedAt: old,
      finishedAt: null,
      amountIn: "1000",
      expectedOutWei: "3000",
      minOutWei: "2900",
      receivedWei: null,
      approveTxHash: null,
      txHash: "0xaa",
      gasWei: null,
      error: null,
    });
    h.store.upsertSwap({
      id: "orphan-unsent",
      tokenAddress: RBLX,
      symbol: "RBLX",
      decimals: 18,
      kind: "numeraire",
      status: "pending",
      step: "quoting",
      provider: null,
      slippageBps: 100,
      startedAt: old,
      finishedAt: null,
      amountIn: "5",
      expectedOutWei: null,
      minOutWei: null,
      receivedWei: null,
      approveTxHash: null,
      txHash: null,
      gasWei: null,
      error: null,
    });
    const list = await h.service.list();
    expect(list.find((s) => s.id === "orphan-sent")).toMatchObject({
      status: "confirmed",
      gasWei: "300",
      receivedWei: "3000",
    });
    expect(list.find((s) => s.id === "orphan-unsent")).toMatchObject({ status: "failed" });
    expect(list.find((s) => s.id === "orphan-unsent")?.error).toMatch(/Interrupted/);
  });

  it("shares the wallet queue with other senders", async () => {
    const queue = new TxQueue();
    const order: string[] = [];
    const blocker = queue.run(() => new Promise<void>((r) => setTimeout(() => (order.push("claim"), r()), 10)));
    const h = harness(dir);
    await h.store.load();
    const service = new SwapService({
      publicClient: h.publicClient as unknown as PublicClient,
      walletClient: h.walletClient as unknown as Clients["walletClient"],
      account: { address: WALLET, type: "local" } as never,
      api: h.api as unknown as LongApi,
      store: h.store,
      portfolio: h.portfolio as unknown as PortfolioService,
      log: h.log as never,
      queue,
    });
    h.walletClient.sendTransaction.mockImplementation((tx: { to: string; data: string }) => {
      order.push("swap");
      h.sent.push(tx);
      return Promise.resolve("0x" + "2".repeat(64));
    });
    const record = await service.start({ token: RIA });
    await blocker;
    await settled(h.store, record.id);
    expect(order[0]).toBe("claim");
    expect(order.slice(1)).toEqual(["swap", "swap"]);
  });
});
