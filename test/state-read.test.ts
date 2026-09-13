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
  });

  it("throws on a malformed file rather than pretending it is empty", async () => {
    await writeFile(join(dir, "state.json"), "{ not json", "utf8");
    await expect(readState(dir)).rejects.toThrow();
  });
});
