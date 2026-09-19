import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Guard } from "../src/guard/limits.js";
import { StateStore, type LaunchRecord } from "../src/store/state.js";

function record(over: Partial<LaunchRecord>): LaunchRecord {
  const at = new Date().toISOString();
  return {
    tweetId: "1",
    tweetUrl: "https://x.com/a/status/1",
    handle: "reuters",
    ruleId: "mention-trump",
    pairSymbol: "DJT",
    name: "n",
    ticker: "T",
    dryRun: false,
    txHash: "0x1",
    tokenAddress: "0x2",
    startedAt: at,
    finishedAt: at,
    elapsedMs: 1,
    error: null,
    ...over,
  };
}

describe("Guard", () => {
  it("applies per-handle, per-rule, and global caps", async () => {
    const store = new StateStore(mkdtempSync(join(tmpdir(), "elimeme-")));
    await store.load();
    const guard = new Guard({ cooldownMinutes: 10, ruleCooldownMinutes: 30, maxPerHour: 2 }, store);

    expect(guard.check({ handle: "reuters", ruleId: "mention-trump" }).ok).toBe(true);
    store.recordLaunch(record({ handle: "reuters", ruleId: "mention-trump" }));

    expect(guard.check({ handle: "reuters", ruleId: "mention-tesla" })).toMatchObject({ ok: false });
    expect(guard.check({ handle: "wsj", ruleId: "mention-trump" }).ok).toBe(false);
    expect(guard.check({ handle: "wsj", ruleId: "mention-tesla" }).ok).toBe(true);
    expect(guard.check({ handle: "wsj", ruleId: "mention-trump", ruleCooldownMinutes: 0 }).ok).toBe(true);

    store.recordLaunch(record({ handle: "wsj", ruleId: "mention-tesla" }));
    expect(guard.check({ handle: "forbes", ruleId: "mention-apple" })).toMatchObject({
      ok: false,
      reason: "global cap: 2/hour reached",
    });
    await store.flush();
  });

  it("ignores failed and dry-run launches for caps but not for cooldowns", async () => {
    const store = new StateStore(mkdtempSync(join(tmpdir(), "elimeme-")));
    await store.load();
    const guard = new Guard({ cooldownMinutes: 10, ruleCooldownMinutes: 30, maxPerHour: 1 }, store);
    store.recordLaunch(record({ handle: "a", ruleId: "r1", error: "boom" }));
    store.recordLaunch(record({ handle: "b", ruleId: "r2", dryRun: true, txHash: null }));
    expect(guard.check({ handle: "a", ruleId: "r1" }).ok).toBe(true);
    expect(guard.check({ handle: "b", ruleId: "r2" }).ok).toBe(false);
    expect(guard.check({ handle: "c", ruleId: "r3" }).ok).toBe(true);
    await store.flush();
  });

  it("re-reads a config thunk on every check, so reloaded rule defaults apply at once", async () => {
    const store = new StateStore(mkdtempSync(join(tmpdir(), "elimeme-")));
    await store.load();
    let maxPerHour = 1;
    const guard = new Guard(() => ({ cooldownMinutes: 0, ruleCooldownMinutes: 0, maxPerHour }), store);
    store.recordLaunch(record({ handle: "a", ruleId: "r1" }));
    expect(guard.check({ handle: "b", ruleId: "r2" })).toMatchObject({
      ok: false,
      reason: "global cap: 1/hour reached",
    });
    maxPerHour = 5;
    expect(guard.check({ handle: "b", ruleId: "r2" }).ok).toBe(true);
    await store.flush();
  });
});
