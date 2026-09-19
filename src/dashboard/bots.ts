/**
 * The dashboard's view of, and hand on, bot processes: lists every bot on the machine from the registry, starts
 * one from this checkout as a detached process, asks a running one to stop through its control file, and only as
 * a last resort kills it.
 *
 * A dashboard starts bots from its own checkout only; it can see and stop any bot, whichever worktree it came
 * from. That keeps "which code is running" a question with one answer: the dashboard that started it.
 */
import { spawn as nodeSpawn, type SpawnOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { formatVersion } from "../config/version.js";
import type { Logger } from "../logger.js";
import {
  isAlive as pidAlive,
  listInstances,
  readControl,
  registryDir,
  removeInstance,
  samePath,
  START_TIMEOUT_MS,
  writeControl,
} from "../runtime/registry.js";
import type { BotOverview, BotWarning, DashboardIdentity, InstanceView, VersionInfo } from "./types.js";

export class BotError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 500,
    readonly code: string,
    readonly logTail?: string[],
  ) {
    super(message);
    this.name = "BotError";
  }
}

/** The slice of child_process.spawn the service uses, so tests can hand in a fake. */
export interface SpawnedProcess {
  pid: number | undefined;
  unref(): void;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  once(event: "error", listener: (err: Error) => void): unknown;
}
export type SpawnFn = (command: string, args: string[], options: SpawnOptions) => SpawnedProcess;

export interface BotDeps {
  home: string;
  cwd: string;
  stateDir: string;
  rulesFile: string;
  cacheDir: string;
  version: VersionInfo;
  envLive: boolean;
  log: Logger;
  spawn?: SpawnFn;
  isAlive?: (pid: number) => boolean;
  /** Hard-kills a pid; process.kill by default, replaceable so tests never touch real processes. */
  kill?: (pid: number) => void;
  now?: () => number;
  /** Environment the child inherits before the dashboard's own additions. */
  baseEnv?: NodeJS.ProcessEnv;
  startTimeoutMs?: number;
  pollMs?: number;
}

/** Default wait for in-flight launches when the dashboard asks a bot to stop. */
export const DEFAULT_DRAIN_MS = 90_000;
const TAIL_BYTES = 256 * 1024;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The last `lines` lines of a file, reading at most the final TAIL_BYTES. */
export async function tailFile(file: string, lines: number): Promise<string[]> {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    const all = buffer.toString("utf8").split(/\r?\n/);
    if (all.length > 0 && all[all.length - 1] === "") all.pop();
    // A partial first line is dropped when the read started mid-file.
    if (length < size && all.length > 0) all.shift();
    return all.slice(-lines);
  } finally {
    await handle.close();
  }
}

export class BotService {
  private readonly spawn: SpawnFn;
  private readonly alive: (pid: number) => boolean;
  private readonly killPid: (pid: number) => void;
  private readonly now: () => number;
  private readonly registry: string;
  private readonly startedAt = new Date().toISOString();

  constructor(private readonly d: BotDeps) {
    this.spawn = d.spawn ?? (nodeSpawn as unknown as SpawnFn);
    this.alive = d.isAlive ?? pidAlive;
    this.killPid = d.kill ?? ((pid) => process.kill(pid));
    this.now = d.now ?? Date.now;
    this.registry = registryDir(d.home);
  }

  identity(): DashboardIdentity {
    return {
      pid: process.pid,
      startedAt: this.startedAt,
      cwd: this.d.cwd,
      stateDir: this.d.stateDir,
      rulesFile: this.d.rulesFile,
      cacheDir: this.d.cacheDir,
      home: this.d.home,
      envLive: this.d.envLive,
      build: this.d.version,
    };
  }

  private instances(): Promise<InstanceView[]> {
    return listInstances(this.registry, { isAlive: this.alive, now: this.now(), hereStateDir: this.d.stateDir });
  }

  /** Pid in STATE_DIR/bot.lock when a bot without registry support (an older build) holds it. */
  private lockedPid(): number | null {
    try {
      const pid = Number(readFileSync(join(this.d.stateDir, "bot.lock"), "utf8").trim());
      return Number.isInteger(pid) && pid > 0 && this.alive(pid) ? pid : null;
    } catch {
      return null;
    }
  }

  async overview(): Promise<BotOverview> {
    const instances = await this.instances();
    const here = instances.find((i) => i.here) ?? null;
    const warnings: BotWarning[] = [];
    if (here) {
      if (!samePath(here.cwd, this.d.cwd)) {
        warnings.push({
          code: "cwd",
          message: `The bot was started from ${here.cwd}, not this checkout. Restart from here to run this checkout's code.`,
        });
      }
      if (!samePath(here.rulesFile, this.d.rulesFile)) {
        warnings.push({
          code: "rules",
          message: `The bot reads ${here.rulesFile}; rules edited here go to ${this.d.rulesFile} and will not reach it.`,
        });
      }
      // A different commit is a mismatch. Uncommitted changes only count when the two run from different
      // checkouts; the same dirty working tree on both sides is the normal state while developing.
      const mine = this.d.version;
      const otherCheckout = !samePath(here.cwd, this.d.cwd);
      if (here.build.sha !== mine.sha || (otherCheckout && (here.build.dirty || mine.dirty))) {
        warnings.push({
          code: "build",
          message: `The bot runs build ${formatVersion(here.build)} while this dashboard runs ${formatVersion(mine)}.`,
        });
      }
      if (here.stale) {
        warnings.push({
          code: "stale",
          message: `No heartbeat since ${here.heartbeatAt}; the process (pid ${here.pid}) may be hung.`,
        });
      }
    } else {
      const locked = this.lockedPid();
      if (locked !== null) {
        warnings.push({
          code: "lock",
          message: `A bot without registry support (pid ${locked}) holds ${join(this.d.stateDir, "bot.lock")}; stop it from its terminal.`,
        });
      }
    }
    const liveWallets = new Map<string, number>();
    for (const i of instances) {
      if (i.effectiveMode === "live")
        liveWallets.set(i.wallet.toLowerCase(), (liveWallets.get(i.wallet.toLowerCase()) ?? 0) + 1);
    }
    for (const [wallet, count] of liveWallets) {
      if (count > 1)
        warnings.push({ code: "live-conflict", message: `${count} live bots share the wallet ${wallet}.` });
    }
    return { dashboard: this.identity(), instances, here, warnings, generatedAt: new Date(this.now()).toISOString() };
  }

  /**
   * Starts the bot from this checkout, detached, logging to STATE_DIR/bot.log, and waits for it to register.
   * The tsx loader is used directly so the pid is the bot's own, not a wrapper's.
   */
  async start(): Promise<InstanceView> {
    const here = (await this.instances()).find((i) => i.here);
    if (here)
      throw new BotError(`a bot is already running on ${this.d.stateDir} (pid ${here.pid})`, 409, "bot_running");
    const locked = this.lockedPid();
    if (locked !== null) {
      throw new BotError(`a bot (pid ${locked}) holds ${join(this.d.stateDir, "bot.lock")}`, 409, "bot_running");
    }

    const launchId = randomUUID();
    const logFile = join(this.d.stateDir, "bot.log");
    mkdirSync(this.d.stateDir, { recursive: true });
    const fd = openSync(logFile, "a");
    const env: NodeJS.ProcessEnv = {
      ...(this.d.baseEnv ?? process.env),
      LOG_JSON: "true",
      ELIMEME_LAUNCH_ID: launchId,
      ELIMEME_LOG_FILE: logFile,
      STATE_DIR: this.d.stateDir,
      RULES_FILE: this.d.rulesFile,
      CACHE_DIR: this.d.cacheDir,
      ELIMEME_HOME: this.d.home,
    };
    delete env["PORT"];
    delete env["DASHBOARD_PORT"];
    const loader = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
    const entry = join(this.d.cwd, "src", "index.ts");

    let exit: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    let spawnError: Error | null = null;
    let child: SpawnedProcess;
    try {
      child = this.spawn(process.execPath, ["--import", loader, entry], {
        cwd: this.d.cwd,
        env,
        detached: true,
        windowsHide: true,
        stdio: ["ignore", fd, fd],
      });
    } finally {
      closeSync(fd);
    }
    child.once("exit", (code, signal) => {
      exit = { code, signal };
    });
    child.once("error", (err) => {
      spawnError = err;
    });
    child.unref();
    this.d.log.info({ pid: child.pid, launchId, logFile, cwd: this.d.cwd }, "bot started");

    const deadline = this.now() + (this.d.startTimeoutMs ?? START_TIMEOUT_MS);
    const pollMs = this.d.pollMs ?? 500;
    for (;;) {
      await sleep(pollMs);
      if (spawnError)
        throw new BotError(`could not start the bot: ${(spawnError as Error).message}`, 500, "start_failed");
      if (exit) {
        const { code, signal } = exit as { code: number | null; signal: NodeJS.Signals | null };
        throw new BotError(
          `the bot exited during start (${signal ?? `code ${code}`}); see the log`,
          500,
          "start_failed",
          await tailFile(logFile, 40).catch(() => []),
        );
      }
      const found = (await this.instances()).find((i) => i.launchId === launchId);
      if (found && found.phase !== "starting") return found;
      if (this.now() >= deadline) {
        if (found) return found;
        throw new BotError(
          `the bot (pid ${child.pid}) did not register within ${Math.round((this.d.startTimeoutMs ?? START_TIMEOUT_MS) / 1000)}s`,
          500,
          "start_failed",
          await tailFile(logFile, 40).catch(() => []),
        );
      }
    }
  }

  private async find(pid: number): Promise<InstanceView> {
    const found = (await this.instances()).find((i) => i.pid === pid);
    if (!found) throw new BotError(`no running bot with pid ${pid}`, 404, "unknown_instance");
    return found;
  }

  /** Asks the bot to finish what it is doing and exit; it withdraws from the registry itself. */
  async stop(pid: number, drainTimeoutMs = DEFAULT_DRAIN_MS): Promise<{ pid: number; requestedAt: string }> {
    const instance = await this.find(pid);
    if (instance.phase === "stopping")
      throw new BotError(`the bot (pid ${pid}) is already stopping`, 409, "already_stopping");
    const requestedAt = new Date(this.now()).toISOString();
    await writeControl(this.registry, pid, {
      action: "stop",
      requestedAt,
      by: `dashboard@${this.d.cwd}`,
      drainTimeoutMs,
    });
    this.d.log.info({ pid, drainTimeoutMs }, "bot stop requested");
    return { pid, requestedAt };
  }

  /** Hard kill, allowed only when a stop request has overrun its drain time or the bot's heartbeat has gone stale. */
  async kill(pid: number): Promise<void> {
    const instance = await this.find(pid);
    const control = await readControl(this.registry, pid);
    const overdue =
      control !== null &&
      instance.phase === "stopping" &&
      this.now() - Date.parse(control.requestedAt) > control.drainTimeoutMs + 5000;
    if (!instance.stale && !overdue) {
      throw new BotError("the bot is running normally; ask it to stop first", 409, "not_stopping");
    }
    try {
      this.killPid(pid);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
    }
    await removeInstance(this.registry, pid);
    this.d.log.warn({ pid }, "bot killed");
  }

  /** Drops a stale registry entry; a live, healthy bot cannot be forgotten. */
  async forget(pid: number): Promise<void> {
    const instance = await this.find(pid);
    if (!instance.stale) throw new BotError("the bot is alive and reporting; stop it instead", 409, "instance_alive");
    await removeInstance(this.registry, pid);
  }

  /** Stops the bot on this state directory (if any), waits for it to exit, and starts one from this checkout. */
  async restart(drainTimeoutMs = DEFAULT_DRAIN_MS): Promise<InstanceView> {
    const here = (await this.instances()).find((i) => i.here);
    if (here) {
      if (here.phase !== "stopping") await this.stop(here.pid, drainTimeoutMs);
      const deadline = this.now() + drainTimeoutMs + 10_000;
      while (this.alive(here.pid)) {
        if (this.now() >= deadline) {
          throw new BotError(`the bot (pid ${here.pid}) did not stop in time`, 409, "stop_timeout");
        }
        await sleep(this.d.pollMs ?? 500);
      }
    }
    return this.start();
  }

  /** Tail of a bot's log: the running instance's file, or this state directory's bot.log. */
  async logTail(pid: number | null, lines = 200): Promise<{ file: string; lines: string[] }> {
    let file = join(this.d.stateDir, "bot.log");
    if (pid !== null) {
      const instance = (await this.instances()).find((i) => i.pid === pid);
      if (instance?.logFile) file = instance.logFile;
    }
    file = resolve(file);
    try {
      return { file, lines: await tailFile(file, Math.max(1, Math.min(lines, 2000))) };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new BotError(`no log at ${file}`, 404, "no_log");
      throw err;
    }
  }
}
