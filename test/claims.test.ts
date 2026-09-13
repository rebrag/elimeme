import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address, PublicClient } from "viem";
import { ClaimError, ClaimService } from "../src/dashboard/claims.js";
import type { PortfolioService } from "../src/dashboard/service.js";
import { DashboardStore } from "../src/dashboard/store.js";
import type { LongApi } from "../src/long/api.js";
import type { Clients } from "../src/long/chain.js";
import type { PoolKey } from "../src/long/fees.js";

const WALLET = "0xD4A2F1679EAC382f13068d2e0b47D37FFc94B13F" as Address;
const TOKEN = "0xd3913e4AcEd9a4f73cEdfB479Cefd3DB9af31E18" as Address;
const NUMERAIRE = "0xF0C4BF4C582cb3836e98394b1d4e7B7281101bE8" as Address;
const HOOK = "0x4e3468951D49f2EEa976eD0D6e75fFCb44a9a544" as Address;
const KEY: PoolKey = { currency0: TOKEN, currency1: NUMERAIRE, fee: 8388608, tickSpacing: 8, hooks: HOOK };

interface Chain {
  status: number;
  shares: bigint;
  fees: [bigint, bigint];
  receiptStatus: "success" | "reverted";
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const stores: DashboardStore[] = [];

function harness(chain: Partial<Chain> = {}, dir: string) {
  const c: Chain = { status: 2, shares: 950000000000000000n, fees: [10n, 20n], receiptStatus: "success", ...chain };
  const sendGate = deferred<void>();
  let nonce = 0;
  const publicClient = {
    readContract: vi.fn(({ functionName }: { functionName: string }) => {
      if (functionName === "getState") return Promise.resolve([NUMERAIRE, 0n, HOOK, "0x", c.status, KEY, 0]);
      if (functionName === "getShares") return Promise.resolve(c.shares);
      return Promise.reject(new Error(`unexpected ${functionName}`));
    }),
    simulateContract: vi.fn(() => Promise.resolve({ result: c.fees, request: {} })),
    waitForTransactionReceipt: vi.fn(({ hash }: { hash: string }) =>
      Promise.resolve({
        transactionHash: hash,
        status: c.receiptStatus,
        gasUsed: 100n,
        effectiveGasPrice: 3n,
        blockNumber: 7n,
      }),
    ),
    getTransactionReceipt: vi.fn(({ hash }: { hash: string }) =>
      Promise.resolve({
        transactionHash: hash,
        status: c.receiptStatus,
        gasUsed: 100n,
        effectiveGasPrice: 3n,
        blockNumber: 7n,
      }),
    ),
  };
  const walletClient = {
    writeContract: vi.fn(async () => {
      await sendGate.promise;
      return `0x${String(++nonce).padStart(64, "0")}`;
    }),
  };
  const api = { refreshBuilderFees: vi.fn(() => Promise.resolve({})) };
  const portfolio = {
    findLaunch: vi.fn((address: string) =>
      Promise.resolve(address.toLowerCase() === TOKEN.toLowerCase() ? { tokenAddress: TOKEN } : undefined),
    ),
    invalidate: vi.fn(),
  };
  const store = new DashboardStore(dir);
  stores.push(store);
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const service = new ClaimService({
    publicClient: publicClient as unknown as PublicClient,
    walletClient: walletClient as unknown as Clients["walletClient"],
    account: { address: WALLET, type: "local" } as never,
    api: api as unknown as LongApi,
    store,
    portfolio: portfolio as unknown as PortfolioService,
    log: log as never,
    refreshDelayMs: 0,
    recheckAfterMs: 0,
  });
  return { service, store, publicClient, walletClient, api, portfolio, sendGate };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

describe("ClaimService", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-claims-"));
  });
  afterEach(async () => {
    await Promise.all(stores.splice(0).map((s) => s.flush()));
    await rm(dir, { recursive: true, force: true });
  });

  it("simulates, sends, confirms, records gas and asks long.xyz to refresh", async () => {
    const h = harness({}, dir);
    await h.store.load();
    h.sendGate.resolve();
    const record = await h.service.start(TOKEN);
    expect(record.status).toBe("pending");
    expect(record.expectedFees0).toBe("10");
    expect(record.currency0).toBe(TOKEN);
    expect(h.publicClient.simulateContract).toHaveBeenCalledTimes(1);
    await flush();
    const settled = h.store.findClaim(record.id);
    expect(settled?.status).toBe("confirmed");
    expect(settled?.gasWei).toBe("300");
    expect(h.store.getReceipt(record.txHash as string)?.gasWei).toBe("300");
    expect(h.portfolio.invalidate).toHaveBeenCalledWith(TOKEN);
    await flush();
    expect(h.api.refreshBuilderFees).toHaveBeenCalledWith(TOKEN, WALLET);
  });

  it("marks a reverted claim as failed", async () => {
    const h = harness({ receiptStatus: "reverted" }, dir);
    await h.store.load();
    h.sendGate.resolve();
    const record = await h.service.start(TOKEN);
    await flush();
    expect(h.store.findClaim(record.id)).toMatchObject({ status: "failed", error: "Transaction reverted" });
    expect(h.api.refreshBuilderFees).not.toHaveBeenCalled();
  });

  it("rejects unknown tokens, unlocked pools, missing shares and empty claims with readable errors", async () => {
    const unknown = harness({}, dir);
    await unknown.store.load();
    await expect(unknown.service.start("0x0000000000000000000000000000000000000001")).rejects.toMatchObject({
      status: 404,
    });
    await expect(unknown.service.start("nope")).rejects.toMatchObject({ status: 404 });

    const exited = harness({ status: 3 }, dir);
    await expect(exited.service.start(TOKEN)).rejects.toMatchObject({ status: 422, code: "pool_not_locked" });

    const noShares = harness({ shares: 0n }, dir);
    await expect(noShares.service.start(TOKEN)).rejects.toMatchObject({ status: 422, code: "no_shares" });

    const empty = harness({ fees: [0n, 0n] }, dir);
    await expect(empty.service.start(TOKEN)).rejects.toMatchObject({ status: 422, code: "nothing_to_claim" });
    expect(empty.walletClient.writeContract).not.toHaveBeenCalled();
  });

  it("refuses a second claim while one is pending and returns it", async () => {
    const h = harness({}, dir);
    await h.store.load();
    h.publicClient.waitForTransactionReceipt.mockImplementation(() => new Promise(() => undefined));
    h.publicClient.getTransactionReceipt.mockImplementation(() => Promise.reject(new Error("not yet")));
    h.sendGate.resolve();
    const first = await h.service.start(TOKEN);
    const err = await h.service.start(TOKEN).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ClaimError);
    expect((err as ClaimError).status).toBe(409);
    expect((err as ClaimError).claim?.id).toBe(first.id);
  });

  it("sends concurrent claims one after another", async () => {
    const h = harness({}, dir);
    await h.store.load();
    const other = "0x0000000000000000000000000000000000000002";
    h.portfolio.findLaunch.mockImplementation(() => Promise.resolve({ tokenAddress: TOKEN }));
    const a = h.service.start(TOKEN);
    const b = h.service.start(other);
    await flush();
    expect(h.walletClient.writeContract).toHaveBeenCalledTimes(1);
    h.sendGate.resolve();
    const [ra, rb] = await Promise.all([a, b]);
    expect(h.walletClient.writeContract).toHaveBeenCalledTimes(2);
    expect(ra.txHash).not.toBe(rb.txHash);
  });

  it("settles a stale pending claim from the receipt when it is read back", async () => {
    const h = harness({}, dir);
    await h.store.load();
    h.publicClient.waitForTransactionReceipt.mockImplementation(() => Promise.reject(new Error("timeout")));
    h.sendGate.resolve();
    const record = await h.service.start(TOKEN);
    await flush();
    expect(h.store.findClaim(record.id)?.status).toBe("pending");
    const read = await h.service.get(record.id);
    expect(read?.status).toBe("confirmed");
  });
});
