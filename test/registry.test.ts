import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { record } from "./helpers/instance.js";
import {
  clearControl,
  instanceFile,
  listInstances,
  pathKey,
  readControl,
  readInstance,
  removeInstance,
  samePath,
  STALE_AFTER_MS,
  writeControl,
  writeInstance,
} from "../src/runtime/registry.js";

describe("instance registry", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-registry-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("lists live instances oldest first, flagging the one on the caller's state directory", async () => {
    await writeInstance(dir, record({ pid: 2, startedAt: "2026-09-19T10:00:00Z", stateDir: "C:/other/state" }));
    await writeInstance(dir, record({ pid: 1, startedAt: "2026-09-19T09:00:00Z" }));
    const list = await listInstances(dir, { isAlive: () => true, hereStateDir: "c:\\repo\\state", platform: "win32" });
    expect(list.map((i) => [i.pid, i.here, i.stale])).toEqual([
      [1, true, false],
      [2, false, false],
    ]);
  });

  it("removes records of dead pids and marks old heartbeats stale", async () => {
    const old = new Date(Date.now() - STALE_AFTER_MS - 1000).toISOString();
    await writeInstance(dir, record({ pid: 7 }));
    await writeInstance(dir, record({ pid: 8, heartbeatAt: old }));
    await writeControl(dir, 7, { action: "stop", requestedAt: old, by: "test", drainTimeoutMs: 1 });
    const list = await listInstances(dir, { isAlive: (pid) => pid === 8 });
    expect(list.map((i) => [i.pid, i.stale])).toEqual([[8, true]]);
    expect(await readdir(dir)).toEqual(["8.json"]);
  });

  it("skips unreadable files and an empty or missing directory", async () => {
    expect(await listInstances(join(dir, "missing"))).toEqual([]);
    await writeFile(instanceFile(dir, 5), "{ nope", "utf8");
    await writeFile(join(dir, "notes.txt"), "x", "utf8");
    expect(await listInstances(dir, { isAlive: () => true })).toEqual([]);
  });

  it("fills blanks in a record from another build", async () => {
    await writeFile(
      instanceFile(dir, 9),
      JSON.stringify({
        pid: 9,
        startedAt: "2026-09-19T09:00:00Z",
        heartbeatAt: new Date().toISOString(),
        cwd: "x",
        stateDir: "y",
      }),
      "utf8",
    );
    const read = await readInstance(dir, 9);
    expect(read?.phase).toBe("running");
    expect(read?.build.packageVersion).toBe("0.0.0");
    expect(read?.feed.connected).toBe(false);
    expect(read?.feed.handles).toEqual([]);
    expect(read?.recentTweets).toEqual([]);
  });

  it("keeps the feed facts of a record whose handle list it cannot read", async () => {
    const at = new Date().toISOString();
    await writeFile(
      instanceFile(dir, 12),
      JSON.stringify({
        pid: 12,
        startedAt: at,
        heartbeatAt: at,
        cwd: "x",
        stateDir: "y",
        feed: { connected: true, connectedAt: at, lastEventAt: at, lastTweetAt: null, handles: "tesla" },
      }),
      "utf8",
    );
    const read = await readInstance(dir, 12);
    expect(read?.feed).toMatchObject({ connected: true, connectedAt: at, handles: [] });
  });

  it("carries recent tweets through, filling in what an older record lacks", async () => {
    const at = new Date().toISOString();
    await writeFile(
      instanceFile(dir, 11),
      JSON.stringify({
        pid: 11,
        startedAt: at,
        heartbeatAt: at,
        cwd: "x",
        stateDir: "y",
        recentTweets: [
          { id: "1", url: "https://x.com/a/status/1", createdAt: at, receivedAt: at, outcome: "launched" },
          { id: "2", url: "https://x.com/a/status/2", createdAt: at, receivedAt: at, outcome: "not-a-thing" },
          {
            id: "3",
            url: "https://x.com/a/status/3",
            createdAt: at,
            receivedAt: at,
            kind: "reply",
            parent: { url: "https://x.com/b/status/0", authorHandle: "b" },
          },
        ],
      }),
      "utf8",
    );
    const read = await readInstance(dir, 11);
    expect(read?.recentTweets).toHaveLength(3);
    expect(read?.recentTweets[0]).toMatchObject({
      id: "1",
      outcome: "launched",
      kind: "original",
      parent: null,
      verified: false,
      label: null,
    });
    expect(read?.recentTweets[1]?.outcome).toBe("unmatched");
    // A parent from before the feed kept the parent's picture and date reads with blanks.
    expect(read?.recentTweets[2]?.parent).toEqual({
      id: "",
      url: "https://x.com/b/status/0",
      authorHandle: "b",
      authorName: "",
      avatarUrl: null,
      verified: false,
      createdAt: null,
      text: "",
      mediaUrls: [],
      stats: null,
    });
    expect(read?.recentTweets[0]).toMatchObject({ followers: null, joinedAt: null, originalAuthor: null });
    // A record from before the other platforms is all X posts; one from a newer build with a platform this build
    // does not know still lists, as "other".
    expect(read?.recentTweets[0]).toMatchObject({ platform: "x", videoUrls: [] });
  });

  it("round-trips the control file and clears it with the instance", async () => {
    await writeControl(dir, 3, { action: "stop", requestedAt: "now", by: "dashboard", drainTimeoutMs: 5000 });
    expect(await readControl(dir, 3)).toMatchObject({ action: "stop", by: "dashboard" });
    await clearControl(dir, 3);
    expect(await readControl(dir, 3)).toBeNull();
    await writeInstance(dir, record({ pid: 3 }));
    await writeControl(dir, 3, { action: "stop", requestedAt: "now", by: "dashboard", drainTimeoutMs: 5000 });
    await removeInstance(dir, 3);
    expect(await readdir(dir)).toEqual([]);
  });

  it("compares paths by identity, not spelling", () => {
    expect(samePath("C:\\Repo\\state", "c:/repo/state/", "win32")).toBe(true);
    expect(samePath("/a/state", "/a/State", "linux")).toBe(false);
    expect(pathKey("C:\\x\\..\\y", "win32")).toBe("c:/y");
  });
});
