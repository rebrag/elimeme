import {
  encodeAbiParameters,
  keccak256,
  zeroAddress,
  type Account,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import type { Clients } from "./chain.js";
import { AIRLOCK_ADDRESS, INITIALIZER_CANDIDATES } from "./constants.js";

/**
 * Creator ("builder") fee claims on long.xyz launches.
 *
 * A launch's pool lives in a Doppler initializer contract. While the pool is Locked (status 2) every fee beneficiary
 * can call `collectFees(poolId)` on that initializer and receives its share of the accrued swap fees, paid in the two
 * pool currencies (the launched token and its numeraire). This mirrors what app.long.xyz does behind its Claim button.
 */

const POOL_KEY_COMPONENTS = [
  { name: "currency0", type: "address" },
  { name: "currency1", type: "address" },
  { name: "fee", type: "uint24" },
  { name: "tickSpacing", type: "int24" },
  { name: "hooks", type: "address" },
] as const;

export const DOPPLER_HOOK_INITIALIZER_ABI = [
  {
    type: "function",
    name: "getState",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      { name: "numeraire", type: "address" },
      { name: "totalTokensOnBondingCurve", type: "uint256" },
      { name: "dopplerHook", type: "address" },
      { name: "graduationDopplerHookCalldata", type: "bytes" },
      { name: "status", type: "uint8" },
      { name: "poolKey", type: "tuple", components: POOL_KEY_COMPONENTS },
      { name: "farTick", type: "int24" },
    ],
  },
  {
    type: "function",
    name: "getShares",
    stateMutability: "view",
    inputs: [
      { name: "poolId", type: "bytes32" },
      { name: "user", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "getCumulatedFees0",
    stateMutability: "view",
    inputs: [{ name: "poolId", type: "bytes32" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "getCumulatedFees1",
    stateMutability: "view",
    inputs: [{ name: "poolId", type: "bytes32" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "collectFees",
    stateMutability: "nonpayable",
    inputs: [{ name: "poolId", type: "bytes32" }],
    outputs: [
      { name: "fees0", type: "uint128" },
      { name: "fees1", type: "uint128" },
    ],
  },
] as const;

export const AIRLOCK_ABI = [
  {
    type: "function",
    name: "getAssetData",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      { name: "numeraire", type: "address" },
      { name: "timelock", type: "address" },
      { name: "governance", type: "address" },
      { name: "liquidityMigrator", type: "address" },
      { name: "poolInitializer", type: "address" },
      { name: "pool", type: "address" },
      { name: "migrationPool", type: "address" },
      { name: "numTokensToSell", type: "uint256" },
      { name: "totalSupply", type: "uint256" },
      { name: "integrator", type: "address" },
    ],
  },
] as const;

export const ERC20_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

/** Doppler PoolStatus: 0 Uninitialized, 1 Initialized, 2 Locked (fees claimable), 3 Exited (migrated). */
export const POOL_STATUS_LOCKED = 2;
export const POOL_STATUS_NAMES: Record<number, string> = {
  0: "uninitialized",
  1: "initialized",
  2: "locked",
  3: "exited",
};

export interface PoolKey {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
}

export interface ResolvedPool {
  initializer: Address;
  numeraire: Address;
  status: number;
  poolKey: PoolKey;
  poolId: Hex;
}

export class PoolNotFoundError extends Error {
  constructor(asset: Address, tried: readonly Address[]) {
    super(`No Doppler pool found for ${asset} (tried ${tried.join(", ")})`);
    this.name = "PoolNotFoundError";
  }
}

/** Uniswap v4 pool id: keccak256 of the ABI-encoded PoolKey. */
export function computePoolId(key: PoolKey): Hex {
  return keccak256(
    encodeAbiParameters(POOL_KEY_COMPONENTS, [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]),
  );
}

async function readPoolState(client: PublicClient, initializer: Address, asset: Address): Promise<ResolvedPool | null> {
  const [numeraire, , , , status, key] = await client.readContract({
    address: initializer,
    abi: DOPPLER_HOOK_INITIALIZER_ABI,
    functionName: "getState",
    args: [asset],
  });
  if (key.hooks === zeroAddress || key.tickSpacing === 0) return null;
  const poolKey: PoolKey = {
    currency0: key.currency0,
    currency1: key.currency1,
    fee: key.fee,
    tickSpacing: key.tickSpacing,
    hooks: key.hooks,
  };
  return { initializer, numeraire, status, poolKey, poolId: computePoolId(poolKey) };
}

/**
 * Finds the initializer that holds the asset's pool: the first candidate whose `getState` returns a real pool key,
 * then whatever the Airlock says the pool initializer is. Reverts on candidates that never saw the asset are expected.
 */
export async function resolvePool(
  client: PublicClient,
  asset: Address,
  candidates: readonly Address[] = INITIALIZER_CANDIDATES,
  airlock: Address = AIRLOCK_ADDRESS,
): Promise<ResolvedPool> {
  const tried: Address[] = [];
  for (const initializer of candidates) {
    tried.push(initializer);
    try {
      const pool = await readPoolState(client, initializer, asset);
      if (pool) return pool;
    } catch {
      /* not this initializer */
    }
  }
  try {
    const data = await client.readContract({
      address: airlock,
      abi: AIRLOCK_ABI,
      functionName: "getAssetData",
      args: [asset],
    });
    const initializer = data[4];
    if (initializer !== zeroAddress && !tried.some((t) => t.toLowerCase() === initializer.toLowerCase())) {
      tried.push(initializer);
      const pool = await readPoolState(client, initializer, asset);
      if (pool) return pool;
    }
  } catch {
    /* airlock does not know the asset either */
  }
  throw new PoolNotFoundError(asset, tried);
}

/** The beneficiary's share of the pool's creator fees, scaled by 1e18 (0.95e18 == 95%). */
export function readPoolShares(client: PublicClient, pool: ResolvedPool, user: Address): Promise<bigint> {
  return client.readContract({
    address: pool.initializer,
    abi: DOPPLER_HOOK_INITIALIZER_ABI,
    functionName: "getShares",
    args: [pool.poolId, user],
  });
}

export interface CollectSimulation {
  fees0: bigint;
  fees1: bigint;
}

/** Dry-runs `collectFees` as `account`; the returned amounts are what the claim would pay out right now. */
export async function simulateCollectFees(
  client: PublicClient,
  pool: ResolvedPool,
  account: Account,
): Promise<CollectSimulation> {
  const { result } = await client.simulateContract({
    address: pool.initializer,
    abi: DOPPLER_HOOK_INITIALIZER_ABI,
    functionName: "collectFees",
    args: [pool.poolId],
    account,
  });
  const [fees0, fees1] = result;
  return { fees0, fees1 };
}

/** Broadcasts the claim from the hot wallet; resolves with the transaction hash once it is accepted by the RPC. */
export function sendCollectFees(wallet: Clients["walletClient"], pool: ResolvedPool): Promise<Hex> {
  return wallet.writeContract({
    address: pool.initializer,
    abi: DOPPLER_HOOK_INITIALIZER_ABI,
    functionName: "collectFees",
    args: [pool.poolId],
  });
}
