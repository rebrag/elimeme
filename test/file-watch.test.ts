import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stampFile, watchFile, type FileStamp } from "../src/runtime/file-watch.js";

describe("watchFile", () => {
  let dir: string;
  let file: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-watch-"));
    file = join(dir, "settings.json");
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("takes the first check as the baseline and fires on a later change of mtime or size", async () => {
    await writeFile(file, "a", "utf8");
    const seen: (FileStamp | null)[] = [];
    const w = watchFile(file, (s) => void seen.push(s), { intervalMs: 0 });
    expect(await w.check()).toBe(false);
    expect(await w.check()).toBe(false);
    await writeFile(file, "ab", "utf8");
    expect(await w.check()).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.size).toBe(2);
    // Same size, new mtime: still a change.
    await utimes(file, new Date(), new Date(Date.now() + 5000));
    expect(await w.check()).toBe(true);
    expect(await w.check()).toBe(false);
    w.stop();
  });

  it("fires when the file appears or disappears, honouring a given baseline", async () => {
    const seen: (FileStamp | null)[] = [];
    const w = watchFile(file, (s) => void seen.push(s), { intervalMs: 0, baseline: null });
    expect(await w.check()).toBe(false);
    await writeFile(file, "x", "utf8");
    expect(await w.check()).toBe(true);
    await rm(file);
    expect(await w.check()).toBe(true);
    expect(seen.map((s) => s === null)).toEqual([false, true]);
    w.stop();
  });

  it("does not fire for the state the caller already loaded", async () => {
    await writeFile(file, "loaded", "utf8");
    const baseline = await stampFile(file);
    let fired = 0;
    const w = watchFile(file, () => void fired++, { intervalMs: 0, baseline });
    expect(await w.check()).toBe(false);
    expect(fired).toBe(0);
    w.stop();
  });

  it("reports callback errors instead of throwing out of the poll", async () => {
    await writeFile(file, "1", "utf8");
    const errors: string[] = [];
    const w = watchFile(
      file,
      () => {
        throw new Error("boom");
      },
      { intervalMs: 0, onError: (e) => void errors.push(e.message) },
    );
    await w.check();
    await writeFile(file, "22", "utf8");
    expect(await w.check()).toBe(false);
    expect(errors).toEqual(["boom"]);
    w.stop();
  });
});
