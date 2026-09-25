import { EventEmitter } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BotError, BotService, tailFile, type BotDeps, type SpawnFn } from "../src/dashboard/bots.js";
import type { VersionInfo } from "../src/dashboard/types.js";
import { readControl, registryDir, writeControl, writeInstance } from "../src/runtime/registry.js";
import { record } from "./helpers/instance.js";

const build: VersionInfo = {
  sha: "a".repeat(40),
  shortSha: "aaaaaaa",
  branch: "main",
  dirty: false,
  worktree: null,
  packageVersion: "0.1.0",
};
const log = pino({ level: "silent" });

interface FakeChild extends EventEmitter {
  pid: number;
  unref(): void;
}

function fakeChild(pid: number): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.pid = pid;
  child.unref = () => undefined;
  return child;
}

describe("BotService", () => {
  let home: string;
  let cwd: string;
  let deps: BotDeps;
  const alive = new Set<number>();
  let killed: number[];

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "elimeme-bots-"));
    cwd = join(home, "checkout");
    alive.clear();
    killed = [];
    deps = {
      home,
      cwd,
      stateDir: join(cwd, "state"),
      rulesFile: join(cwd, "rules.yaml"),
      cacheDir: join(cwd, "cache"),
      version: build,
      envLive: false,
      log,
      isAlive: (pid) => alive.has(pid),
      kill: (pid) => void killed.push(pid),
      startTimeoutMs: 400,
      pollMs: 20,
    };
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  const here = (over: Parameters<typeof record>[0] = {}) =>
    record({ pid: 500, cwd, stateDir: join(cwd, "state"), rulesFile: join(cwd, "rules.yaml"), build, ...over });

  it("starts a bot detached from this checkout and resolves once it registers as running", async () => {
    let spawned: { command: string; args: string[]; options: Record<string, unknown> } | null = null;
    const spawn: SpawnFn = (command, args, options) => {
      spawned = { command, args, options: options as Record<string, unknown> };
      const env = options.env as NodeJS.ProcessEnv;
      alive.add(777);
      // The bot registers a moment later, first as starting, then running.
      setTimeout(() => {
        void writeInstance(
          registryDir(home),
          here({ pid: 777, launchId: env["ELIMEME_LAUNCH_ID"] ?? null, phase: "starting" }),
        ).then(() =>
          setTimeout(
            () => void writeInstance(registryDir(home), here({ pid: 777, launchId: env["ELIMEME_LAUNCH_ID"] ?? null })),
            40,
          ),
        );
      }, 30);
      return fakeChild(777);
    };
    const service = new BotService({ ...deps, spawn, baseEnv: { PATH: "x", PORT: "4780", DASHBOARD_PORT: "1" } });
    const started = await service.start();
    expect(started.pid).toBe(777);
    expect(started.phase).toBe("running");
    const s = spawned as unknown as { command: string; args: string[]; options: Record<string, unknown> };
    expect(s.command).toBe(process.execPath);
    expect(s.args[0]).toBe("--import");
    expect(s.args[1]).toMatch(/^file:\/\/.*tsx/);
    expect(s.args[2]).toBe(join(cwd, "src", "index.ts"));
    expect(s.options).toMatchObject({ cwd, detached: true, windowsHide: true });
    const env = s.options["env"] as NodeJS.ProcessEnv;
    expect(env["STATE_DIR"]).toBe(join(cwd, "state"));
    expect(env["ELIMEME_HOME"]).toBe(home);
    expect(env["LOG_JSON"]).toBe("true");
    expect(env["ELIMEME_LOG_FILE"]).toBe(join(cwd, "state", "bot.log"));
    expect(env["PORT"]).toBeUndefined();
    expect(env["DASHBOARD_PORT"]).toBeUndefined();
    expect(env["PATH"]).toBe("x");
    // The log file was created for appending.
    expect(await readdir(join(cwd, "state"))).toContain("bot.log");
  });

  it("reports an early exit as a failed start with the log tail", async () => {
    const spawn: SpawnFn = () => {
      const child = fakeChild(778);
      setTimeout(() => {
        void writeFile(join(cwd, "state", "bot.log"), "line one\nfatal: J7_JWT is not set\n", "utf8").then(() =>
          child.emit("exit", 1, null),
        );
      }, 20);
      return child;
    };
    const service = new BotService({ ...deps, spawn });
    const err = await service.start().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BotError);
    expect(err).toMatchObject({ status: 500, code: "start_failed", logTail: ["line one", "fatal: J7_JWT is not set"] });
  });

  it("gives up when nothing registers in time, and refuses to start twice", async () => {
    const service = new BotService({ ...deps, spawn: () => fakeChild(779) });
    await expect(service.start()).rejects.toMatchObject({ code: "start_failed" });
    alive.add(500);
    await writeInstance(registryDir(home), here());
    await expect(service.start()).rejects.toMatchObject({ status: 409, code: "bot_running" });
  });

  it("refuses to start over an older build's bot.lock", async () => {
    await writeFile(join(cwd, "state", "bot.lock"), "4242", "utf8").catch(async () => {
      await rm(join(cwd, "state"), { recursive: true, force: true });
    });
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(cwd, "state"), { recursive: true });
    await writeFile(join(cwd, "state", "bot.lock"), "4242", "utf8");
    alive.add(4242);
    const service = new BotService({ ...deps, spawn: () => fakeChild(1) });
    await expect(service.start()).rejects.toMatchObject({ code: "bot_running" });
    const overview = await service.overview();
    expect(overview.warnings.map((w) => w.code)).toEqual(["lock"]);
  });

  it("stops through the control file, kills only when overdue or stale, and forgets only stale records", async () => {
    alive.add(500);
    await writeInstance(registryDir(home), here());
    const service = new BotService(deps);
    await expect(service.kill(500)).rejects.toMatchObject({ code: "not_stopping" });
    await expect(service.forget(500)).rejects.toMatchObject({ code: "instance_alive" });

    const stopped = await service.stop(500, 1000);
    expect(stopped.pid).toBe(500);
    expect(await readControl(registryDir(home), 500)).toMatchObject({ action: "stop", drainTimeoutMs: 1000 });
    await expect(service.stop(600)).rejects.toMatchObject({ status: 404, code: "unknown_instance" });

    await writeInstance(registryDir(home), here({ phase: "stopping" }));
    await expect(service.stop(500)).rejects.toMatchObject({ code: "already_stopping" });
    await expect(service.kill(500)).rejects.toMatchObject({ code: "not_stopping" });

    // Past its drain time the kill goes through and the record is dropped.
    await writeControl(registryDir(home), 500, {
      action: "stop",
      requestedAt: new Date(Date.now() - 20_000).toISOString(),
      by: "t",
      drainTimeoutMs: 1000,
    });
    await service.kill(500);
    expect(killed).toEqual([500]);
    expect((await service.overview()).instances).toEqual([]);

    const stale = here({ pid: 501, heartbeatAt: new Date(Date.now() - 60_000).toISOString() });
    alive.add(501);
    await writeInstance(registryDir(home), stale);
    expect((await service.overview()).warnings.map((w) => w.code)).toContain("stale");
    await service.forget(501);
    expect((await service.overview()).instances).toEqual([]);
  });

  it("warns when the running bot differs from this dashboard in checkout, rules file or build", async () => {
    // Explicit start times: instances list oldest first, and records made within one millisecond would tie.
    const startedAt = (s: number) => new Date(Date.now() - 60_000 + s * 1000).toISOString();
    alive.add(500);
    await writeInstance(
      registryDir(home),
      here({
        startedAt: startedAt(0),
        cwd: join(home, "elsewhere"),
        rulesFile: join(home, "elsewhere", "rules.yaml"),
        build: { ...build, sha: "b".repeat(40), shortSha: "bbbbbbb" },
        feed: {
          connected: true,
          connectedAt: "now",
          lastEventAt: "now",
          lastTweetAt: null,
          handles: ["tesla"],
          tracking: { checkedAt: null, untracked: [], error: null },
        },
      }),
    );
    alive.add(9);
    await writeInstance(
      registryDir(home),
      record({
        pid: 9,
        startedAt: startedAt(1),
        stateDir: join(home, "other-state"),
        effectiveMode: "live",
        wallet: "0xabc",
      }),
    );
    alive.add(10);
    await writeInstance(
      registryDir(home),
      record({
        pid: 10,
        startedAt: startedAt(2),
        stateDir: join(home, "third-state"),
        effectiveMode: "live",
        wallet: "0xABC",
      }),
    );
    const service = new BotService(deps);
    const overview = await service.overview();
    expect(overview.here?.pid).toBe(500);
    // The feed facts, the handle list included, reach the dashboard as the bot published them.
    expect(overview.here?.feed).toMatchObject({ connected: true, handles: ["tesla"] });
    expect(overview.instances.map((i) => i.pid)).toEqual([500, 9, 10]);
    expect(overview.warnings.map((w) => w.code).sort()).toEqual(["build", "cwd", "live-conflict", "rules"]);
    expect(overview.dashboard).toMatchObject({ cwd, envLive: false, build });
  });

  it("restarts: asks the current bot to stop, waits for it to die, then starts", async () => {
    alive.add(500);
    await writeInstance(registryDir(home), here());
    const spawn: SpawnFn = (_c, _a, options) => {
      const env = options.env as NodeJS.ProcessEnv;
      alive.add(900);
      setTimeout(
        () => void writeInstance(registryDir(home), here({ pid: 900, launchId: env["ELIMEME_LAUNCH_ID"] ?? null })),
        20,
      );
      return fakeChild(900);
    };
    const service = new BotService({ ...deps, spawn });
    // The old bot "exits" once the stop request lands; its record and control file then go with it.
    let sawStop = false;
    const watcher = setInterval(() => {
      void readControl(registryDir(home), 500).then((control) => {
        if (control?.action === "stop" && !sawStop) {
          sawStop = true;
          alive.delete(500);
          clearInterval(watcher);
        }
      });
    }, 10);
    const next = await service.restart(500);
    clearInterval(watcher);
    expect(sawStop).toBe(true);
    expect(next.pid).toBe(900);
    expect((await service.overview()).instances.map((i) => i.pid)).toEqual([900]);
  });

  it("tails the log of the running instance or of this state directory", async () => {
    const service = new BotService(deps);
    await expect(service.logTail(null)).rejects.toMatchObject({ status: 404, code: "no_log" });
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(cwd, "state"), { recursive: true });
    const lines = Array.from({ length: 300 }, (_, i) => `line ${i}`);
    await writeFile(join(cwd, "state", "bot.log"), lines.join("\r\n") + "\r\n", "utf8");
    const tail = await service.logTail(null, 3);
    expect(tail.lines).toEqual(["line 297", "line 298", "line 299"]);
    expect(await tailFile(join(cwd, "state", "bot.log"), 1000)).toHaveLength(300);
    alive.add(500);
    await writeInstance(registryDir(home), here({ logFile: join(home, "custom.log") }));
    await writeFile(join(home, "custom.log"), "custom\n", "utf8");
    expect((await service.logTail(500)).lines).toEqual(["custom"]);
    expect(await readFile(join(home, "custom.log"), "utf8")).toBe("custom\n");
  });
});
