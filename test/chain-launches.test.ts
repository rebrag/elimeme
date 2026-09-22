import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address, PublicClient } from "viem";
import type { Pair } from "../src/config/pairs.js";
import { ChainLaunchScanner } from "../src/dashboard/chain-launches.js";
import { DashboardStore } from "../src/dashboard/store.js";

const WALLET = "0xD4A2F1679EAC382f13068d2e0b47D37FFc94B13F" as Address;
const SPCX = "0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa" as Address;
const NEW_PAIR = "0x5555555555555555555555555555555555555555" as Address;
const pairs: Pair[] = [
  { symbol: "ETH", name: "Ether", kind: "native", address: "0x0000000000000000000000000000000000000000", decimals: 18 },
  { symbol: "SPCX", name: "SpaceX", kind: "stock", address: SPCX, decimals: 18 },
];

interface FakeLaunch {
  token: Address;
  block: bigint;
  numeraire: Address;
  ticker: string;
}

const ALIEN: FakeLaunch = {
  token: "0x977eB5EB7A8b99973C88b8de27bD9069E9fE1E18",
  block: 69_915_771n,
  numeraire: SPCX,
  ticker: "ALIEN",
};
const ARM: FakeLaunch = {
  token: "0x78b6e10337FEd7b0DA480678e7Ea6f62fD191E18",
  block: 69_934_822n,
  numeraire: NEW_PAIR,
  ticker: "ARM",
};

/**
 * A chain holding `launches` from this wallet. `maxRange` makes `getLogs` refuse wider ranges, the way many RPCs
 * cap them; `head` is the latest block.
 */
function fakeChain(launches: FakeLaunch[], opts: { head: bigint; maxRange?: bigint }) {
  const client = {
    head: opts.head,
    getBlockNumber: vi.fn(() => Promise.resolve(client.head)),
    getLogs: vi.fn(
      ({ fromBlock, toBlock, args }: { fromBlock: bigint; toBlock: bigint; args: { creator: Address } }) => {
        if (opts.maxRange !== undefined && toBlock - fromBlock > opts.maxRange) {
          return Promise.reject(new Error("block range too large"));
        }
        expect(args.creator).toBe(WALLET);
        return Promise.resolve(
          launches
            .filter((l) => l.block >= fromBlock && l.block <= toBlock)
            .map((l) => ({
              args: {
                asset: l.token.toLowerCase(),
                creator: WALLET,
                meta: { numeraire: l.numeraire.toLowerCase(), name: `${l.ticker} coin`, symbol: l.ticker },
              },
              transactionHash: `0x${l.block.toString(16).padStart(64, "0")}`,
              blockNumber: l.block,
            })),
        );
      },
    ),
    // Block timestamps: one second per ten blocks from the epoch, as good as any for a test.
    getBlock: vi.fn(({ blockNumber }: { blockNumber: bigint }) => Promise.resolve({ timestamp: blockNumber / 10n })),
    // The pair long.xyz added after pairs.json was extracted answers for itself.
    multicall: vi.fn(({ contracts }: { contracts: { address: Address; functionName: string }[] }) =>
      Promise.resolve(
        contracts.map((c) =>
          c.address === NEW_PAIR
            ? { status: "success", result: { symbol: "NEWCO", name: "New Co", decimals: 6 }[c.functionName] }
            : { status: "failure", error: new Error("not a token") },
        ),
      ),
    ),
  };
  return client;
}

describe("ChainLaunchScanner", () => {
  let dir: string;
  let store: DashboardStore;
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-chain-launches-"));
    store = new DashboardStore(dir);
    await store.load();
    log.warn.mockClear();
  });
  afterEach(async () => {
    await store.flush();
    await rm(dir, { recursive: true, force: true });
    vi.useRealTimers();
  });

  function scanner(client: ReturnType<typeof fakeChain>) {
    return new ChainLaunchScanner({
      publicClient: client as unknown as PublicClient,
      wallet: WALLET,
      store,
      pairs,
      log: log as never,
    });
  }

  it("finds the wallet's launches from the first block, with their pair, time and ticker, and keeps them", async () => {
    const client = fakeChain([ALIEN, ARM], { head: 70_000_000n });
    const launches = await scanner(client).launches();
    expect(client.getLogs).toHaveBeenCalledTimes(1);
    expect(client.getLogs.mock.calls[0]?.[0]).toMatchObject({ fromBlock: 0n, toBlock: 70_000_000n });
    expect(launches).toEqual([
      {
        token: ALIEN.token,
        txHash: `0x${ALIEN.block.toString(16).padStart(64, "0")}`,
        blockNumber: "69915771",
        launchedAt: new Date(6_991_577_000).toISOString(),
        name: "ALIEN coin",
        ticker: "ALIEN",
        numeraire: { address: SPCX, symbol: "SPCX", name: "SpaceX", decimals: 18 },
      },
      expect.objectContaining({
        token: ARM.token,
        ticker: "ARM",
        numeraire: { address: NEW_PAIR, symbol: "NEWCO", name: "New Co", decimals: 6 },
      }),
    ]);
    // Only the pair missing from pairs.json was asked of the chain.
    expect(client.multicall).toHaveBeenCalledTimes(1);

    // Persisted: a dashboard restarted on the same store has them before its first scan, and resumes after the head.
    await store.flush();
    const reloaded = new DashboardStore(dir);
    await reloaded.load();
    expect(reloaded.chainLaunches).toMatchObject({ creator: WALLET, scannedTo: "70000000" });
    expect(reloaded.chainLaunches?.launches.map((l) => l.ticker)).toEqual(["ALIEN", "ARM"]);
  });

  it("resumes from the last block it covered and adds only what is new", async () => {
    const client = fakeChain([ALIEN], { head: 69_920_000n });
    const s = scanner(client);
    expect((await s.launches()).map((l) => l.ticker)).toEqual(["ALIEN"]);

    client.head = 69_940_000n;
    const later = fakeChain([ALIEN, ARM], { head: 69_940_000n });
    client.getLogs.mockImplementation(later.getLogs);
    await s.sync();
    expect(client.getLogs.mock.calls[1]?.[0]).toMatchObject({ fromBlock: 69_920_001n, toBlock: 69_940_000n });
    expect((await s.launches()).map((l) => l.ticker)).toEqual(["ALIEN", "ARM"]);
  });

  it("splits a range the RPC refuses until it answers", async () => {
    const client = fakeChain([ALIEN, ARM], { head: 70_000_000n, maxRange: 10_000_000n });
    const launches = await scanner(client).launches();
    expect(launches.map((l) => l.ticker)).toEqual(["ALIEN", "ARM"]);
    const answered = client.getLogs.mock.results.filter((r) => r.type === "return").length;
    expect(answered).toBeGreaterThan(1);
    expect(store.chainLaunches?.scannedTo).toBe("70000000");
  });

  it("keeps what it found through a failed scan and does not retry it before the interval", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-09-22T20:00:00Z"), toFake: ["Date"] });
    const client = fakeChain([ALIEN], { head: 69_920_000n });
    const s = scanner(client);
    await s.launches();
    client.getBlockNumber.mockImplementation(() => Promise.reject(new Error("429 Too Many Requests")));

    vi.setSystemTime(Date.parse("2026-09-22T20:01:00Z"));
    // A scan is due: the answer comes from what was found, and the scan runs behind it.
    expect((await s.launches()).map((l) => l.ticker)).toEqual(["ALIEN"]);
    await s.sync();
    expect(s.error).toBe("429 Too Many Requests");
    expect(log.warn).toHaveBeenCalled();
    const calls = client.getBlockNumber.mock.calls.length;

    // Within the interval a plain read does not scan again; Refresh does.
    await s.launches();
    expect(client.getBlockNumber).toHaveBeenCalledTimes(calls);
    await s.launches("revalidate");
    expect(client.getBlockNumber).toHaveBeenCalledTimes(calls + 1);
  });

  it("does not wait on a failing first scan more than once per interval", async () => {
    const client = fakeChain([], { head: 1n });
    client.getBlockNumber.mockImplementation(() => Promise.reject(new Error("rpc down")));
    const s = scanner(client);
    expect(await s.launches()).toEqual([]);
    expect(await s.launches()).toEqual([]);
    expect(client.getBlockNumber).toHaveBeenCalledTimes(1);
  });

  it("starts over when the stored scan was for another wallet", async () => {
    store.setChainLaunches({
      creator: "0x1111111111111111111111111111111111111111",
      scannedTo: "69999999",
      launches: [],
    });
    const client = fakeChain([ALIEN], { head: 70_000_000n });
    expect((await scanner(client).launches()).map((l) => l.ticker)).toEqual(["ALIEN"]);
    expect(client.getLogs.mock.calls[0]?.[0]).toMatchObject({ fromBlock: 0n });
    expect(store.chainLaunches?.creator).toBe(WALLET);
  });
});
