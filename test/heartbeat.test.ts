import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startHeartbeat } from "../src/runtime/heartbeat.js";
import { readInstance, writeControl, type Control } from "../src/runtime/registry.js";
import { BotStatus } from "../src/runtime/status.js";

const identity = {
  instanceId: "i",
  launchId: "l",
  pid: 4242,
  startedAt: "2026-09-19T09:00:00.000Z",
  cwd: "C:/repo",
  stateDir: "C:/repo/state",
  rulesFile: "C:/repo/rules.yaml",
  cacheDir: "C:/repo/cache",
  logFile: null,
  wallet: "0xabc",
  envLive: false,
  build: { sha: null, shortSha: null, branch: null, dirty: null, worktree: null, packageVersion: "0.1.0" },
};

describe("heartbeat", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-heartbeat-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("publishes the status each tick, triggers a stop once, and withdraws on stop", async () => {
    const status = new BotStatus(identity);
    const stops: Control[] = [];
    const hb = startHeartbeat({
      dir,
      status,
      onStop: (c) => void stops.push(c),
      log: pino({ level: "silent" }),
      intervalMs: 60_000,
    });
    await hb.tick();
    expect((await readInstance(dir, 4242))?.phase).toBe("starting");

    status.setPhase("running");
    status.feedConnected(true);
    status.tweetSeen();
    status.launchStarted();
    status.failed("boom");
    await hb.tick();
    const rec = await readInstance(dir, 4242);
    expect(rec).toMatchObject({
      phase: "running",
      inFlight: 1,
      feed: { connected: true },
      lastError: { message: "boom" },
    });
    expect(rec?.feed.lastTweetAt).not.toBeNull();

    await writeControl(dir, 4242, { action: "stop", requestedAt: "now", by: "dashboard", drainTimeoutMs: 10 });
    await hb.tick();
    await hb.tick();
    expect(stops).toHaveLength(1);
    expect(stops[0]?.by).toBe("dashboard");

    await hb.stop();
    expect(await readdir(dir)).toEqual([]);
    await hb.tick();
    expect(await readdir(dir)).toEqual([]);
  });

  it("snapshots settings and rules state", () => {
    const status = new BotStatus(identity, () => new Date("2026-09-19T10:00:00.000Z"));
    status.applySettings(
      {
        version: 1,
        revision: 3,
        updatedAt: null,
        mode: "live",
        imageSource: "reuse",
        reuseMissPolicy: "skip",
        reuseMinAthMcap: 1,
        reuseImageTimeoutMs: 1,
        liveImageTimeoutMs: 1,
        generateImageTimeoutMs: 1,
        claudeModel: "c",
        imageModel: "i",
      },
      "dry-run",
      { liveRefused: "wallet empty" },
    );
    status.rulesLoaded(5, 33);
    status.rulesRejected(6, "unknown pair");
    const snap = status.snapshot();
    expect(snap.mode).toBe("live");
    expect(snap.effectiveMode).toBe("dry-run");
    expect(snap.settings).toEqual({
      revision: 3,
      appliedAt: "2026-09-19T10:00:00.000Z",
      error: null,
      liveRefused: "wallet empty",
    });
    expect(snap.rules).toMatchObject({ mtimeMs: 6, count: 33, valid: false, error: "unknown pair" });
    expect(snap.heartbeatAt).toBe("2026-09-19T10:00:00.000Z");
    status.launchStarted();
    status.launchFinished();
    status.launchFinished();
    expect(status.snapshot().inFlight).toBe(0);
  });
});
