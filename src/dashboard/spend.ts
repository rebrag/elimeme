/**
 * The Credits view: what the bot's paid API calls cost, what for, and what each one bought. Built from the
 * ledger in STATE_DIR/spend.jsonl (see store/spend.ts); `buildSpendView` is pure so it can be tested on its own.
 */
import { stat } from "node:fs/promises";
import { readSpendLog, type SpendLog } from "../store/spend.js";
import type {
  SpendAccountRow,
  SpendCall,
  SpendCallOutcome,
  SpendCallView,
  SpendDay,
  SpendOutcome,
  SpendPurpose,
  SpendPurposeRow,
  SpendRange,
  SpendTokens,
  SpendView,
} from "./types.js";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const RANGE_MS: Record<SpendRange, number> = { "24h": DAY, "7d": 7 * DAY, "30d": 30 * DAY, all: Infinity };
export const SPEND_RANGES = Object.keys(RANGE_MS) as SpendRange[];
const DAILY_DAYS = 30;
const RECENT_LIMIT = 100;

export function isSpendRange(value: unknown): value is SpendRange {
  return typeof value === "string" && value in RANGE_MS;
}

/** A local calendar day as YYYY-MM-DD; the dashboard and the browser share a machine, so local time is theirs. */
export function localDay(t: Date): string {
  const m = String(t.getMonth() + 1).padStart(2, "0");
  const d = String(t.getDate()).padStart(2, "0");
  return `${t.getFullYear()}-${m}-${d}`;
}

function startOfLocalDay(t: Date): number {
  return new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
}

const zeroTokens = (): SpendTokens => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });

function addTokens(into: SpendTokens, t: SpendTokens | null): void {
  if (!t) return;
  into.input += t.input;
  into.cacheWrite += t.cacheWrite;
  into.cacheRead += t.cacheRead;
  into.output += t.output;
}

/** What a call's tweet came to: the launch outcome if one was booked, `pending` if not yet, `none` outside a launch. */
function outcomeOf(call: SpendCall, outcomes: Map<string, SpendOutcome>): { kind: SpendCallOutcome; o?: SpendOutcome } {
  if (!call.tag) return { kind: "none" };
  const o = outcomes.get(call.tag.tweetId);
  return o ? { kind: o.outcome, o } : { kind: "pending" };
}

/** A call made for a tweet that did not become a live coin: its launch was skipped, failed, or only a dry run. */
function wasted(call: SpendCall, o: SpendOutcome | undefined): boolean {
  if (!call.tag) return false;
  if (call.tag.dryRun) return true;
  if (!o) return false;
  return o.outcome !== "launched" || o.dryRun;
}

export interface SpendViewInput {
  log: SpendLog;
  file: string;
  range: SpendRange;
  now: Date;
}

export function buildSpendView({ log, file, range, now }: SpendViewInput): SpendView {
  const calls: SpendCall[] = [];
  const outcomes = new Map<string, SpendOutcome>();
  for (const e of log.entries) {
    if (e.type === "call") calls.push(e);
    else outcomes.set(e.tweetId, e);
  }
  calls.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  const nowMs = now.getTime();
  const usdOf = (c: SpendCall) => c.usd ?? 0;
  const sumSince = (from: number) => calls.reduce((s, c) => (Date.parse(c.at) >= from ? s + usdOf(c) : s), 0);
  const totals = {
    today: sumSince(startOfLocalDay(now)),
    last7d: sumSince(nowMs - 7 * DAY),
    last30d: sumSince(nowMs - 30 * DAY),
    all: sumSince(-Infinity),
  };

  const from = nowMs - RANGE_MS[range];
  const inRange = calls.filter((c) => Date.parse(c.at) >= from);

  const purposes = new Map<SpendPurpose, SpendPurposeRow>();
  const accounts = new Map<string, SpendAccountRow & { seen: Map<string, SpendCallOutcome | "dry-run"> }>();
  const sources = new Map<string, { source: string; calls: number; usd: number }>();
  let usd = 0;
  let failedCalls = 0;
  let unpricedCalls = 0;
  let wastedUsd = 0;

  for (const c of inRange) {
    const cost = usdOf(c);
    usd += cost;
    if (!c.ok) failedCalls++;
    else if (c.usd === null) unpricedCalls++;
    const { kind, o } = outcomeOf(c, outcomes);
    const isWaste = wasted(c, o);
    if (isWaste) wastedUsd += cost;

    const p = purposes.get(c.purpose) ?? {
      purpose: c.purpose,
      provider: c.provider,
      calls: 0,
      failed: 0,
      usd: 0,
      tokens: zeroTokens(),
    };
    p.calls++;
    if (!c.ok) p.failed++;
    p.usd += cost;
    addTokens(p.tokens, c.tokens);
    purposes.set(c.purpose, p);

    const s = sources.get(c.source) ?? { source: c.source, calls: 0, usd: 0 };
    s.calls++;
    s.usd += cost;
    sources.set(c.source, s);

    const key = c.tag ? `${c.tag.handle}\u0000${c.tag.ruleId}` : `\u0001${c.source}`;
    const a = accounts.get(key) ?? {
      handle: c.tag?.handle ?? null,
      ruleId: c.tag?.ruleId ?? null,
      source: c.source,
      tweets: 0,
      launched: 0,
      dryRuns: 0,
      skipped: 0,
      failed: 0,
      usd: 0,
      wastedUsd: 0,
      seen: new Map(),
    };
    a.usd += cost;
    if (isWaste) a.wastedUsd += cost;
    if (c.tag) {
      // One tweet usually costs several calls; its outcome is counted once.
      const fate = c.tag.dryRun || (kind === "launched" && o?.dryRun) ? "dry-run" : kind;
      a.seen.set(c.tag.tweetId, fate);
    }
    accounts.set(key, a);
  }

  const byAccount: SpendAccountRow[] = [...accounts.values()]
    .map(({ seen, ...row }) => {
      for (const fate of seen.values()) {
        row.tweets++;
        if (fate === "launched") row.launched++;
        else if (fate === "dry-run") row.dryRuns++;
        else if (fate === "skipped") row.skipped++;
        else if (fate === "failed") row.failed++;
      }
      return row;
    })
    .sort((a, b) => b.usd - a.usd);

  const liveLaunches = [...outcomes.values()].filter(
    (o) => o.outcome === "launched" && !o.dryRun && Date.parse(o.at) >= from,
  ).length;

  const daily: SpendDay[] = [];
  const dayIndex = new Map<string, SpendDay>();
  for (let i = DAILY_DAYS - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const day: SpendDay = { date: localDay(d), usd: 0, byPurpose: {} };
    daily.push(day);
    dayIndex.set(day.date, day);
  }
  for (const c of calls) {
    const day = dayIndex.get(localDay(new Date(c.at)));
    if (!day || c.usd === null) continue;
    day.usd += c.usd;
    day.byPurpose[c.purpose] = (day.byPurpose[c.purpose] ?? 0) + c.usd;
  }

  const recent: SpendCallView[] = inRange
    .slice(-RECENT_LIMIT)
    .reverse()
    .map((c) => {
      const { kind, o } = outcomeOf(c, outcomes);
      return { ...c, outcome: kind, outcomeDetail: o?.detail ?? null };
    });

  return {
    file,
    since:
      log.entries.length > 0 ? log.entries.reduce((min, e) => (e.at < min ? e.at : min), log.entries[0]!.at) : null,
    generatedAt: now.toISOString(),
    totals,
    range,
    usd,
    calls: inRange.length,
    failedCalls,
    unpricedCalls,
    liveLaunches,
    perLiveLaunch: liveLaunches > 0 ? usd / liveLaunches : null,
    wastedUsd,
    byPurpose: [...purposes.values()].sort((a, b) => b.usd - a.usd),
    byAccount,
    bySource: [...sources.values()].sort((a, b) => b.usd - a.usd),
    daily,
    recent,
    malformed: log.malformed,
  };
}

/** Reads the ledger, re-parsing it only when the file changed on disk. */
export class SpendReader {
  private cache: { key: string; log: SpendLog } | undefined;

  constructor(readonly file: string) {}

  async log(): Promise<SpendLog> {
    let key = "missing";
    try {
      const s = await stat(this.file);
      key = `${s.mtimeMs}:${s.size}`;
    } catch {
      /* a missing ledger reads as empty */
    }
    if (this.cache?.key === key) return this.cache.log;
    const log = await readSpendLog(this.file);
    this.cache = { key, log };
    return log;
  }

  async view(range: SpendRange, now = new Date()): Promise<SpendView> {
    return buildSpendView({ log: await this.log(), file: this.file, range, now });
  }

  /** Every priced credit on record, and when the record starts; for the portfolio summary. */
  async total(): Promise<{ usd: number; since: string | null }> {
    const log = await this.log();
    let usd = 0;
    let since: string | null = null;
    for (const e of log.entries) {
      if (since === null || e.at < since) since = e.at;
      if (e.type === "call") usd += e.usd ?? 0;
    }
    return { usd, since };
  }
}
