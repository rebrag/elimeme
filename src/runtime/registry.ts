/**
 * Machine-wide registry of running bots: ELIMEME_HOME/instances/<pid>.json, rewritten by each bot every second.
 * Any dashboard on the machine can list every bot, whichever checkout or state directory it runs from, which is
 * what makes several git worktrees safe to work in: nothing runs unseen.
 *
 * The same directory carries the control channel, <pid>.control.json. A dashboard writes a stop request there and
 * the bot acts on it at its next heartbeat. A file rather than a signal because on Windows process.kill ends the
 * process without running any handler, and the bot must finish in-flight launches and flush its state first.
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { DECISION_DEFAULTS, IMAGE_SOURCES, NAME_SOURCES, PAIR_SOURCES, TICKER_SOURCES } from "../config/decisions.js";
import type { InstanceRecord, InstanceView } from "../dashboard/types.js";
import { FEED_PLATFORMS } from "../feed/platforms.js";

export const HEARTBEAT_MS = 1000;
/** A heartbeat older than this while the pid is alive means the bot hung, or the pid was reused. */
export const STALE_AFTER_MS = 10_000;
/** How long a start waits for the new process to show up as running before reporting it as still starting. */
export const START_TIMEOUT_MS = 20_000;

export function registryDir(home: string): string {
  return join(home, "instances");
}

export function instanceFile(dir: string, pid: number): string {
  return join(dir, `${pid}.json`);
}

export function controlFile(dir: string, pid: number): string {
  return join(dir, `${pid}.control.json`);
}

const nullableString = z.string().nullable().default(null);

const VersionSchema = z
  .object({
    sha: nullableString,
    shortSha: nullableString,
    branch: nullableString,
    dirty: z.boolean().nullable().default(null),
    worktree: nullableString,
    packageVersion: z.string().default("0.0.0"),
  })
  .loose();

const CheckSchema = z.object({ name: z.string(), ok: z.boolean(), detail: z.string() }).loose();

const feedCount = z.number().int().nonnegative().nullable().default(null);
const FeedStatsSchema = z.object({ likes: feedCount, replies: feedCount, retweets: feedCount, views: feedCount });

export const FeedTweetSchema = z
  .object({
    id: z.string(),
    url: z.string(),
    text: z.string().default(""),
    authorName: z.string().default(""),
    authorHandle: z.string().default(""),
    avatarUrl: nullableString,
    verified: z.boolean().default(false),
    mediaUrls: z.array(z.string()).default([]),
    videoUrls: z.array(z.string()).catch([]),
    kind: z.enum(["original", "reply", "retweet", "quote", "external"]).catch("original"),
    /** A platform this build does not know is still shown, as "other". */
    platform: z.enum(FEED_PLATFORMS).catch((ctx) => (ctx.input === undefined ? "x" : "other")),
    originalAuthor: z
      .object({
        handle: z.string(),
        name: z.string().default(""),
        avatarUrl: nullableString,
        verified: z.boolean().default(false),
      })
      .loose()
      .nullable()
      .default(null),
    label: nullableString,
    followers: z.number().int().nonnegative().nullable().default(null),
    joinedAt: nullableString,
    createdAt: z.string(),
    receivedAt: z.string(),
    parent: z
      .object({
        id: z.string().default(""),
        url: z.string(),
        authorHandle: z.string(),
        authorName: z.string().default(""),
        avatarUrl: nullableString,
        verified: z.boolean().default(false),
        createdAt: nullableString,
        text: z.string().default(""),
        mediaUrls: z.array(z.string()).default([]),
        stats: FeedStatsSchema.nullable().default(null),
      })
      .loose()
      .nullable()
      .default(null),
    rule: nullableString,
    outcome: z.enum(["unmatched", "paused", "skipped", "launching", "launched", "failed"]).catch("unmatched"),
    detail: nullableString,
  })
  .loose();

/**
 * Lenient on purpose: a record from an older or newer build still lists, with blanks for what it lacks.
 * Only the fields the dashboard cannot do without are required.
 */
export const InstanceRecordSchema = z
  .object({
    version: z.literal(1).default(1),
    instanceId: z.string().default(""),
    launchId: nullableString,
    pid: z.number().int().positive(),
    startedAt: z.string(),
    heartbeatAt: z.string(),
    phase: z.enum(["starting", "running", "stopping"]).default("running"),
    cwd: z.string(),
    stateDir: z.string(),
    rulesFile: z.string().default(""),
    cacheDir: z.string().default(""),
    logFile: nullableString,
    wallet: z.string().default(""),
    envLive: z.boolean().default(false),
    mode: z.enum(["live", "dry-run", "paused"]).default("dry-run"),
    effectiveMode: z.enum(["live", "dry-run", "paused"]).default("dry-run"),
    // Records from bots built before the decision versions existed carry none; they ran the defaults.
    pairSource: z.enum(PAIR_SOURCES).default(DECISION_DEFAULTS.pair),
    tickerSource: z.enum(TICKER_SOURCES).default(DECISION_DEFAULTS.ticker),
    nameSource: z.enum(NAME_SOURCES).default(DECISION_DEFAULTS.name),
    imageSource: z.enum(IMAGE_SOURCES).default("rules"),
    reuseMissPolicy: z.enum(["skip", "fallback"]).default("fallback"),
    settings: z
      .object({
        revision: z.number().int().default(0),
        appliedAt: nullableString,
        error: nullableString,
        liveRefused: nullableString,
      })
      .loose()
      .default({ revision: 0, appliedAt: null, error: null, liveRefused: null }),
    rules: z
      .object({
        file: z.string().default(""),
        mtimeMs: z.number().nullable().default(null),
        count: z.number().int().default(0),
        valid: z.boolean().default(true),
        error: nullableString,
        loadedAt: nullableString,
      })
      .loose()
      .default({ file: "", mtimeMs: null, count: 0, valid: true, error: null, loadedAt: null }),
    feed: z
      .object({
        connected: z.boolean().default(false),
        connectedAt: nullableString,
        lastEventAt: nullableString,
        lastTweetAt: nullableString,
        handles: z.array(z.string()).catch([]),
        tracking: z
          .object({
            checkedAt: nullableString,
            untracked: z.array(z.object({ handle: z.string(), reason: z.string() })).catch([]),
            error: nullableString,
          })
          .loose()
          .catch({ checkedAt: null, untracked: [], error: null }),
      })
      .loose()
      .default({
        connected: false,
        connectedAt: null,
        lastEventAt: null,
        lastTweetAt: null,
        handles: [],
        tracking: { checkedAt: null, untracked: [], error: null },
      }),
    inFlight: z.number().int().default(0),
    /** A list a newer build wrote in a shape this one cannot read is dropped, never the whole record. */
    recentTweets: z.array(FeedTweetSchema).catch([]),
    checks: z.array(CheckSchema).default([]),
    lastError: z.object({ at: z.string(), message: z.string() }).nullable().default(null),
    build: VersionSchema.default({
      sha: null,
      shortSha: null,
      branch: null,
      dirty: null,
      worktree: null,
      packageVersion: "0.0.0",
    }),
  })
  .loose();

export const ControlSchema = z
  .object({
    action: z.literal("stop"),
    requestedAt: z.string(),
    by: z.string(),
    /** How long the bot may wait for in-flight launches before it exits anyway. */
    drainTimeoutMs: z.number().int().positive(),
  })
  .loose();
export type Control = z.infer<typeof ControlSchema>;

/** Whether a pid is running. EPERM means it exists but belongs to someone else, which still counts. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Path identity for "is this bot on my state directory": absolute, forward slashes, case-folded on Windows. */
export function pathKey(path: string, platform: NodeJS.Platform = process.platform): string {
  const abs = resolve(path).replace(/\\/g, "/").replace(/\/+$/, "");
  return platform === "win32" ? abs.toLowerCase() : abs;
}

export function samePath(a: string, b: string, platform?: NodeJS.Platform): boolean {
  return pathKey(a, platform) === pathKey(b, platform);
}

/**
 * Windows refuses to rename over a file another process has open, and a dashboard reads these records every
 * second, so the swap is tried a few times a few milliseconds apart before it is given up.
 */
const RENAME_ATTEMPTS = 6;
const RENAME_RETRY_MS = 15;

async function writeJson(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), "utf8");
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(tmp, file);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if ((code !== "EPERM" && code !== "EBUSY") || attempt >= RENAME_ATTEMPTS) throw err;
      await new Promise((r) => setTimeout(r, RENAME_RETRY_MS * attempt));
    }
  }
}

export async function writeInstance(dir: string, record: InstanceRecord): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeJson(instanceFile(dir, record.pid), record);
}

export async function removeInstance(dir: string, pid: number): Promise<void> {
  await rm(instanceFile(dir, pid), { force: true });
  await rm(controlFile(dir, pid), { force: true });
}

export async function readInstance(dir: string, pid: number): Promise<InstanceRecord | null> {
  try {
    const raw: unknown = JSON.parse(await readFile(instanceFile(dir, pid), "utf8"));
    return InstanceRecordSchema.parse(raw);
  } catch {
    return null;
  }
}

export interface ListOptions {
  now?: number;
  isAlive?: (pid: number) => boolean;
  /** The caller's state directory; instances on it are flagged `here`. */
  hereStateDir?: string;
  platform?: NodeJS.Platform;
}

/**
 * Every bot on the machine, oldest first. Records of dead pids are removed on the way (a crash or a hard kill
 * leaves them behind); unreadable files are skipped.
 */
export async function listInstances(dir: string, opts: ListOptions = {}): Promise<InstanceView[]> {
  const now = opts.now ?? Date.now();
  const alive = opts.isAlive ?? isAlive;
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const out: InstanceView[] = [];
  for (const name of names) {
    const match = /^(\d+)\.json$/.exec(name);
    if (!match) continue;
    const pid = Number(match[1]);
    const record = await readInstance(dir, pid);
    if (!record) continue;
    if (!alive(record.pid)) {
      await removeInstance(dir, record.pid);
      continue;
    }
    const beat = Date.parse(record.heartbeatAt);
    out.push({
      ...record,
      stale: !Number.isFinite(beat) || now - beat > STALE_AFTER_MS,
      here: opts.hereStateDir !== undefined && samePath(record.stateDir, opts.hereStateDir, opts.platform),
    });
  }
  out.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.pid - b.pid);
  return out;
}

export async function writeControl(dir: string, pid: number, control: Control): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeJson(controlFile(dir, pid), control);
}

export async function readControl(dir: string, pid: number): Promise<Control | null> {
  try {
    const raw: unknown = JSON.parse(await readFile(controlFile(dir, pid), "utf8"));
    return ControlSchema.parse(raw);
  } catch {
    return null;
  }
}

export async function clearControl(dir: string, pid: number): Promise<void> {
  await rm(controlFile(dir, pid), { force: true });
}
