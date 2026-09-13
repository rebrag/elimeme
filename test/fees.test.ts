import { describe, expect, it, vi } from "vitest";
import type { Address, PublicClient } from "viem";
import type { Clients } from "../src/long/chain.js";
import {
  computePoolId,
  PoolNotFoundError,
  resolvePool,
  sendCollectFees,
  simulateCollectFees,
  type PoolKey,
} from "../src/long/fees.js";

const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const INIT_A = "0x00000000000000000000000000000000000000aa" as Address;
const INIT_B = "0x00000000000000000000000000000000000000bb" as Address;
const AIRLOCK = "0x00000000000000000000000000000000000000cc" as Address;
const ASSET = "0xd3913e4AcEd9a4f73cEdfB479Cefd3DB9af31E18" as Address;
const NUMERAIRE = "0xF0C4BF4C582cb3836e98394b1d4e7B7281101bE8" as Address;
const HOOK = "0x4e3468951D49f2EEa976eD0D6e75fFCb44a9a544" as Address;

/** The real $RIA pool key on Robinhood Chain; its id is what long.xyz reports as auction_pool.pool_id. */
const RIA_KEY: PoolKey = { currency0: ASSET, currency1: NUMERAIRE, fee: 8388608, tickSpacing: 8, hooks: HOOK };
const RIA_POOL_ID = "0xa45e7fec314e3831eef6fdd7f12c1efb124287fc59b894666e85cca6af4fc2b5";

function stateTuple(status: number, key: PoolKey) {
  return [NUMERAIRE, 0n, key.hooks, "0x", status, key, 0] as const;
}

function fakePublic(
  readContract: (args: { address: Address; functionName: string; args?: readonly unknown[] }) => unknown,
) {
  return {
    readContract: vi.fn((args: { address: Address; functionName: string; args?: readonly unknown[] }) =>
      Promise.resolve(readContract(args)),
    ),
  } as unknown as PublicClient;
}

describe("computePoolId", () => {
  it("matches the pool id long.xyz reports for the launch", () => {
    expect(computePoolId(RIA_KEY)).toBe(RIA_POOL_ID);
  });
});

describe("resolvePool", () => {
  it("skips initializers that revert and returns the first real pool", async () => {
    const client = fakePublic(({ address, functionName }) => {
      if (functionName !== "getState") throw new Error("unexpected");
      if (address === INIT_A) throw new Error("PoolNotFound");
      return stateTuple(2, RIA_KEY);
    });
    const pool = await resolvePool(client, ASSET, [INIT_A, INIT_B], AIRLOCK);
    expect(pool.initializer).toBe(INIT_B);
    expect(pool.status).toBe(2);
    expect(pool.poolId).toBe(RIA_POOL_ID);
    expect(pool.numeraire).toBe(NUMERAIRE);
  });

  it("ignores an empty pool key and falls back to the Airlock's initializer", async () => {
    const client = fakePublic(({ address, functionName }) => {
      if (functionName === "getAssetData") return [NUMERAIRE, ZERO, ZERO, ZERO, INIT_B, ZERO, ZERO, 0n, 0n, ZERO];
      if (address === INIT_A) return stateTuple(2, { ...RIA_KEY, hooks: ZERO, tickSpacing: 0 });
      return stateTuple(3, RIA_KEY);
    });
    const pool = await resolvePool(client, ASSET, [INIT_A], AIRLOCK);
    expect(pool.initializer).toBe(INIT_B);
    expect(pool.status).toBe(3);
  });

  it("throws PoolNotFoundError when nobody knows the asset", async () => {
    const client = fakePublic(() => {
      throw new Error("revert");
    });
    await expect(resolvePool(client, ASSET, [INIT_A], AIRLOCK)).rejects.toBeInstanceOf(PoolNotFoundError);
  });
});

describe("collectFees", () => {
  const pool = {
    initializer: INIT_A,
    numeraire: NUMERAIRE,
    status: 2,
    poolKey: RIA_KEY,
    poolId: computePoolId(RIA_KEY),
  } as const;

  it("simulates as the wallet and returns both amounts", async () => {
    const simulateContract = vi.fn(() => Promise.resolve({ result: [10n, 20n], request: {} }));
    const client = { simulateContract } as unknown as PublicClient;
    const account = { address: "0x00000000000000000000000000000000000000dd" as Address, type: "local" as const };
    const sim = await simulateCollectFees(client, pool, account as never);
    expect(sim).toEqual({ fees0: 10n, fees1: 20n });
    const call = simulateContract.mock.calls[0] as unknown as [
      { address: Address; functionName: string; args: unknown[]; account: unknown },
    ];
    expect(call[0].address).toBe(INIT_A);
    expect(call[0].functionName).toBe("collectFees");
    expect(call[0].args).toEqual([pool.poolId]);
    expect(call[0].account).toBe(account);
  });

  it("sends collectFees(poolId) to the initializer", async () => {
    const writeContract = vi.fn(() => Promise.resolve("0xhash"));
    const wallet = { writeContract } as unknown as Clients["walletClient"];
    expect(await sendCollectFees(wallet, pool)).toBe("0xhash");
    const call = writeContract.mock.calls[0] as unknown as [
      { address: Address; functionName: string; args: unknown[] },
    ];
    expect(call[0]).toMatchObject({ address: INIT_A, functionName: "collectFees", args: [pool.poolId] });
  });
});
