import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readState, StateStore } from "../src/store/state.js";

describe("readState", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-state-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reads an empty state when the file does not exist", async () => {
    const state = await readState(join(dir, "nope"));
    expect(state.launches).toEqual([]);
  });

  it("reads what the bot's store wrote", async () => {
    const store = new StateStore(dir);
    await store.load();
    store.recordLaunch({
      tweetId: "1",
      tweetUrl: "https://x.com/a/status/1",
      handle: "a",
      ruleId: "r",
      pairSymbol: "TSLA",
      name: "N",
      ticker: "T",
      dryRun: false,
      txHash: "0x1",
      tokenAddress: "0x2",
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:01.000Z",
      elapsedMs: 1000,
      error: null,
    });
    await store.flush();
    const state = await readState(dir);
    expect(state.launches).toHaveLength(1);
    expect(state.launches[0]?.ticker).toBe("T");
    expect(state.launches[0]?.image).toBeUndefined();
  });

  it("keeps how a launch's picture was chosen", async () => {
    const image = {
      mode: "reuse" as const,
      source: "reused" as const,
      reuse: {
        queries: ["chain", "greenchaindoggo"],
        borrowed: {
          chain: "eth",
          address: "0xa2cd3d43c775978a96bdbf12d733d5a1ed94fb18",
          name: "Chain",
          symbol: "XCN",
          tier: "ticker" as const,
          ticker: "XCN",
          athMarketCapUsd: 595_141_000,
          holders: 56_415,
          logoUrl: "https://gmgn.ai/external-res/4525a962bf607420621c871ec926aaa5_v2.webp",
        },
      },
    };
    const store = new StateStore(dir);
    await store.load();
    store.recordLaunch({
      tweetId: "1",
      tweetUrl: "https://x.com/a/status/1",
      handle: "a",
      ruleId: "r",
      pairSymbol: "TSLA",
      name: "Green Chain Doggo",
      ticker: "GREENCHAIN",
      dryRun: false,
      txHash: "0x1",
      tokenAddress: "0x2",
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:01.000Z",
      elapsedMs: 1000,
      error: null,
      image,
    });
    await store.flush();
    expect((await readState(dir)).launches[0]?.image).toEqual(image);
  });

  it("loads a borrowed logo recorded before the launch took its ticker from it, with a null ticker", async () => {
    const store = new StateStore(dir);
    await store.load();
    // As the provenance code wrote it before `ticker` existed.
    const older = {
      chain: "eth",
      address: "0xa2cd3d43c775978a96bdbf12d733d5a1ed94fb18",
      name: "Chain",
      symbol: "XCN",
      tier: "ticker" as const,
      athMarketCapUsd: 595_141_000,
      holders: 56_415,
      logoUrl: "https://gmgn.ai/external-res/4525a962bf607420621c871ec926aaa5_v2.webp",
    };
    const image = {
      mode: "reuse" as const,
      source: "reused" as const,
      reuse: { queries: ["chain"], borrowed: older as typeof older & { ticker: string | null } },
    };
    store.recordLaunch({
      tweetId: "2",
      tweetUrl: "https://x.com/a/status/2",
      handle: "a",
      ruleId: "r",
      pairSymbol: "TSLA",
      name: "Green Chain Doggo",
      ticker: "GREENCHAIN",
      dryRun: false,
      txHash: "0x1",
      tokenAddress: "0x2",
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:01.000Z",
      elapsedMs: 1000,
      error: null,
      image,
    });
    await store.flush();
    const [record] = (await readState(dir)).launches;
    expect(record?.image?.reuse?.borrowed?.ticker).toBeNull();
    expect(record?.image?.reuse?.borrowed?.symbol).toBe("XCN");
    expect(record?.decisions).toBeUndefined();
  });

  it("keeps which versions decided a launch", async () => {
    const store = new StateStore(dir);
    await store.load();
    const decisions = {
      pair: "namer" as const,
      ticker: "company" as const,
      name: "spelled-joke" as const,
      image: "reuse" as const,
      pairOutcome: "chosen" as const,
    };
    store.recordLaunch({
      tweetId: "3",
      tweetUrl: "https://x.com/a/status/3",
      handle: "a",
      ruleId: "r",
      pairSymbol: "OPENAIx1L",
      name: "Cat GPT",
      ticker: "CATGPT",
      dryRun: false,
      txHash: "0x1",
      tokenAddress: "0x3",
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:01.000Z",
      elapsedMs: 1000,
      error: null,
      decisions,
    });
    await store.flush();
    expect((await readState(dir)).launches[0]?.decisions).toEqual(decisions);
  });

  it("throws on a malformed file rather than pretending it is empty", async () => {
    await writeFile(join(dir, "state.json"), "{ not json", "utf8");
    await expect(readState(dir)).rejects.toThrow();
  });
});
