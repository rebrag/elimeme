import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claudeTokens } from "../src/brain/claude.js";
import { claudeCallCost, imageCallCost } from "../src/config/pricing.js";
import { buildSpendView, localDay, SpendReader } from "../src/dashboard/spend.js";
import type { SpendCall, SpendEntry, SpendOutcome, SpendTag } from "../src/dashboard/types.js";
import { parseSpendLog, readSpendLog, SpendLedger } from "../src/store/spend.js";

const NOW = new Date(2026, 8, 23, 18, 0, 0);
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

function tag(tweetId: string, over: Partial<SpendTag> = {}): SpendTag {
  return { tweetId, handle: "realdonaldtrump", ruleId: "trump", dryRun: false, ...over };
}

function call(over: Partial<SpendCall>): SpendCall {
  return {
    v: 1,
    type: "call",
    at: hoursAgo(1),
    source: "bot",
    provider: "anthropic",
    purpose: "naming",
    model: "claude-sonnet-5",
    ok: true,
    error: null,
    ms: 900,
    tokens: { input: 900, cacheWrite: 0, cacheRead: 0, output: 300 },
    usd: 0.01,
    basis: "tokens",
    tag: tag("1"),
    ...over,
  };
}

function outcome(tweetId: string, kind: SpendOutcome["outcome"], over: Partial<SpendOutcome> = {}): SpendOutcome {
  return { v: 1, type: "outcome", at: hoursAgo(1), tweetId, outcome: kind, detail: null, dryRun: false, ...over };
}

describe("pricing a call from its usage", () => {
  it("charges cache writes at 1.25x (5 minutes) or 2x (1 hour) input and reads at a tenth", () => {
    // Sonnet 5: $2 in, $10 out per million.
    const usd = claudeCallCost("claude-sonnet-5", {
      input: 1_000_000,
      cacheWrite5m: 1_000_000,
      cacheWrite1h: 1_000_000,
      cacheRead: 1_000_000,
      output: 1_000_000,
    });
    expect(usd).toBeCloseTo(2 + 2.5 + 4 + 0.2 + 10, 9);
  });

  it("uses a model's own cache-read rate where it has one", () => {
    const tokens = { input: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 1_000_000, output: 0 };
    expect(claudeCallCost("claude-fable-5-1", tokens)).toBeCloseTo(0.25, 9);
    expect(claudeCallCost("claude-opus-5", tokens)).toBeCloseTo(0.5, 9);
    expect(claudeCallCost("claude-unknown", tokens)).toBeNull();
  });

  it("reads the billed token counts out of a Messages API usage block", () => {
    const usage = {
      input_tokens: 40,
      output_tokens: 300,
      cache_creation_input_tokens: 700,
      cache_read_input_tokens: 0,
      cache_creation: { ephemeral_5m_input_tokens: 600, ephemeral_1h_input_tokens: 100 },
    } as Parameters<typeof claudeTokens>[0];
    expect(claudeTokens(usage)).toEqual({ input: 40, cacheWrite5m: 600, cacheWrite1h: 100, cacheRead: 0, output: 300 });
    const noBreakdown = { ...usage, cache_creation: null, cache_read_input_tokens: null };
    expect(claudeTokens(noBreakdown)).toEqual({
      input: 40,
      cacheWrite5m: 700,
      cacheWrite1h: 0,
      cacheRead: 0,
      output: 300,
    });
  });

  it("prices a picture from its tokens, or at the list price when OpenAI reports none", () => {
    // gpt-image-1: text $5, image input $10, output $40 per million.
    expect(imageCallCost("gpt-image-1", { textIn: 100, imageIn: 500, output: 1056 })).toBeCloseTo(
      (100 * 5 + 500 * 10 + 1056 * 40) / 1e6,
      9,
    );
    expect(imageCallCost("gpt-image-1", null)).toBe(0.042);
    expect(imageCallCost("gpt-image-9", null)).toBeNull();
  });
});

describe("the spend ledger", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-spend-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("appends one line per call and per outcome, stamped with the source, and reads them back", async () => {
    const file = join(dir, "state", "spend.jsonl");
    const ledger = new SpendLedger(file, "bot");
    ledger.call({
      provider: "anthropic",
      purpose: "naming",
      model: "claude-sonnet-5",
      ok: true,
      error: null,
      ms: 900,
      tokens: { input: 900, cacheWrite: 0, cacheRead: 0, output: 300 },
      usd: 0.01,
      basis: "tokens",
      tag: tag("1"),
    });
    ledger.outcome("1", "skipped", "image is not a meme", false);
    await ledger.flush();
    const lines = (await readFile(file, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(2);
    const log = await readSpendLog(file);
    expect(log.malformed).toBe(0);
    expect(log.entries[0]).toMatchObject({ type: "call", source: "bot", purpose: "naming", usd: 0.01 });
    expect(log.entries[1]).toMatchObject({ type: "outcome", tweetId: "1", outcome: "skipped" });
  });

  it("skips torn or foreign lines without losing the rest", () => {
    const good = JSON.stringify(call({}));
    const log = parseSpendLog(`${good}\n{"v":1,"type":"call"\nnot json\n\n${good}`);
    expect(log.entries).toHaveLength(2);
    expect(log.malformed).toBe(2);
  });

  it("reads a missing ledger as empty", async () => {
    expect(await readSpendLog(join(dir, "nope.jsonl"))).toEqual({ entries: [], malformed: 0 });
  });

  it("re-reads the file only when it changed, and totals every priced call", async () => {
    const file = join(dir, "spend.jsonl");
    const reader = new SpendReader(file);
    expect(await reader.total()).toEqual({ usd: 0, since: null });
    await writeFile(file, `${JSON.stringify(call({ usd: 0.25, at: "2026-09-20T00:00:00.000Z" }))}\n`);
    expect(await reader.total()).toEqual({ usd: 0.25, since: "2026-09-20T00:00:00.000Z" });
    await writeFile(
      file,
      `${JSON.stringify(call({ usd: 0.25, at: "2026-09-20T00:00:00.000Z" }))}\n${JSON.stringify(call({ usd: 0.5 }))}\n`,
    );
    expect((await reader.total()).usd).toBe(0.75);
  });
});

describe("the Credits view", () => {
  const view = (entries: SpendEntry[], range: "24h" | "7d" | "30d" | "all" = "7d") =>
    buildSpendView({ log: { entries, malformed: 0 }, file: "spend.jsonl", range, now: NOW });

  it("ties each call to how its tweet ended and counts credits on tweets that never became a live coin", () => {
    const entries: SpendEntry[] = [
      // Tweet 1: meme check, then naming, then launched live.
      call({ purpose: "image-check", usd: 0.004, tag: tag("1") }),
      call({ purpose: "naming", usd: 0.01, tag: tag("1") }),
      outcome("1", "launched", { detail: "Big Eagle ($EAGLE)" }),
      // Tweet 2: meme check said no.
      call({ purpose: "image-check", usd: 0.004, tag: tag("2") }),
      outcome("2", "skipped", { detail: "image is not a meme" }),
      // Tweet 3: a dry run that launched.
      call({ purpose: "naming", usd: 0.01, tag: tag("3", { handle: "tesla", ruleId: "tesla", dryRun: true }) }),
      call({
        provider: "openai",
        purpose: "picture-fresh",
        model: "gpt-image-1",
        usd: 0.042,
        tag: tag("3", { handle: "tesla", ruleId: "tesla", dryRun: true }),
      }),
      outcome("3", "launched", { dryRun: true }),
      // Tweet 4: still in flight.
      call({ purpose: "naming", usd: 0.01, tag: tag("4") }),
      // A failed call: not priced.
      call({ purpose: "naming", ok: false, error: "timeout", usd: null, tokens: null, basis: null, tag: tag("4") }),
      // A script outside any launch.
      call({
        source: "pregenerate",
        provider: "openai",
        purpose: "picture-keyword",
        model: "gpt-image-1",
        usd: 0.042,
        tag: null,
      }),
    ];
    const v = view(entries);
    expect(v.usd).toBeCloseTo(0.004 + 0.01 + 0.004 + 0.01 + 0.042 + 0.01 + 0.042, 9);
    expect(v.calls).toBe(8);
    expect(v.failedCalls).toBe(1);
    expect(v.liveLaunches).toBe(1);
    expect(v.perLiveLaunch).toBeCloseTo(v.usd, 9);
    // Skipped tweet 2 plus dry-run tweet 3; the in-flight tweet and the script are not waste.
    expect(v.wastedUsd).toBeCloseTo(0.004 + 0.01 + 0.042, 9);

    expect(v.byPurpose.map((p) => [p.purpose, p.calls])).toEqual([
      ["picture-fresh", 1],
      ["picture-keyword", 1],
      ["naming", 4],
      ["image-check", 2],
    ]);
    const naming = v.byPurpose.find((p) => p.purpose === "naming");
    expect(naming).toMatchObject({ failed: 1, tokens: { input: 2700, output: 900 } });

    const trump = v.byAccount.find((a) => a.handle === "realdonaldtrump");
    expect(trump).toMatchObject({ tweets: 3, launched: 1, skipped: 1, failed: 0, dryRuns: 0 });
    expect(trump?.wastedUsd).toBeCloseTo(0.004, 9);
    const tesla = v.byAccount.find((a) => a.handle === "tesla");
    expect(tesla).toMatchObject({ tweets: 1, dryRuns: 1, launched: 0 });
    const script = v.byAccount.find((a) => a.handle === null);
    expect(script).toMatchObject({ source: "pregenerate", tweets: 0, usd: 0.042 });

    expect(v.bySource.map((s) => s.source)).toEqual(["bot", "pregenerate"]);
    expect(v.recent[0]).toMatchObject({ purpose: "picture-keyword", outcome: "none" });
    const pending = v.recent.find((r) => r.tag?.tweetId === "4");
    expect(pending?.outcome).toBe("pending");
    const launched = v.recent.find((r) => r.tag?.tweetId === "1");
    expect(launched).toMatchObject({ outcome: "launched", outcomeDetail: "Big Eagle ($EAGLE)" });
  });

  it("totals today, 7 and 30 days and all time whatever the range, and filters the rest by it", () => {
    const entries: SpendEntry[] = [
      call({ at: hoursAgo(2), usd: 1 }),
      call({ at: hoursAgo(30), usd: 2 }),
      call({ at: hoursAgo(24 * 10), usd: 4 }),
      call({ at: hoursAgo(24 * 40), usd: 8 }),
    ];
    const v = view(entries, "24h");
    expect(v.totals).toEqual({ today: 1, last7d: 3, last30d: 7, all: 15 });
    expect(v.usd).toBe(1);
    expect(view(entries, "all").usd).toBe(15);
    expect(v.since).toBe(hoursAgo(24 * 40));
  });

  it("lays out the last 30 local days, oldest first, split by purpose", () => {
    const v = view([
      call({ at: hoursAgo(1), usd: 0.5, purpose: "naming" }),
      call({ at: hoursAgo(1), usd: 0.25, purpose: "image-check" }),
      call({ at: hoursAgo(24 * 29), usd: 1 }),
      call({ at: hoursAgo(24 * 31), usd: 100 }),
    ]);
    expect(v.daily).toHaveLength(30);
    expect(v.daily.at(-1)).toEqual({ date: localDay(NOW), usd: 0.75, byPurpose: { naming: 0.5, "image-check": 0.25 } });
    expect(v.daily[0]?.usd).toBe(1);
    expect(v.daily.reduce((s, d) => s + d.usd, 0)).toBe(1.75);
  });

  it("reads an empty ledger as nothing spent yet", () => {
    const v = view([]);
    expect(v).toMatchObject({ since: null, usd: 0, calls: 0, perLiveLaunch: null, byAccount: [], recent: [] });
  });
});
