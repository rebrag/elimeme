import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/config/env.js";
import {
  effectiveImageMode,
  live,
  readSettings,
  resolveSettings,
  seedsFromEnv,
  SettingsConflict,
  settingsFile,
  writeSettings,
} from "../src/config/settings.js";
import type { SettingsSeeds } from "../src/dashboard/types.js";

const seeds: SettingsSeeds = {
  mode: "dry-run",
  pairSource: "rule",
  tickerSource: "punchline",
  nameSource: "around-ticker",
  imageSource: "reuse",
  reuseMissPolicy: "skip",
  reuseMinAthMcap: 25_000,
  reuseImageTimeoutMs: 5000,
  liveImageTimeoutMs: 12_000,
  generateImageTimeoutMs: 40_000,
  claudeModel: "claude-sonnet-5",
  imageModel: "gpt-image-1",
};

describe("settings", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-settings-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("seeds from the environment, with LIVE deciding the mode", () => {
    const env = {
      LIVE: true,
      PAIR_SOURCE: "namer",
      TICKER_SOURCE: "subject",
      NAME_SOURCE: "phrase",
      IMAGE_SOURCE: "rules",
      REUSE_MISS_POLICY: "fallback",
      REUSE_MIN_ATH_MCAP: 1,
      REUSE_IMAGE_TIMEOUT_MS: 2,
      LIVE_IMAGE_TIMEOUT_MS: 3,
      IMAGE_GENERATE_TIMEOUT_MS: 4,
      CLAUDE_MODEL: "c",
      IMAGE_MODEL: "i",
    } as unknown as Env;
    expect(seedsFromEnv(env)).toEqual({
      mode: "live",
      pairSource: "namer",
      tickerSource: "subject",
      nameSource: "phrase",
      imageSource: "rules",
      reuseMissPolicy: "fallback",
      reuseMinAthMcap: 1,
      reuseImageTimeoutMs: 2,
      liveImageTimeoutMs: 3,
      generateImageTimeoutMs: 4,
      claudeModel: "c",
      imageModel: "i",
    });
    expect(seedsFromEnv({ ...env, LIVE: false }).mode).toBe("dry-run");
  });

  it("reads the seeds at revision 0 when the file is missing", async () => {
    const read = await readSettings(dir, seeds);
    expect(read).toEqual({
      settings: { version: 1, revision: 0, updatedAt: null, ...seeds },
      exists: false,
      mtimeMs: null,
    });
  });

  it("fills missing fields from the seeds and keeps the file's own values", () => {
    const s = resolveSettings({ revision: 3, mode: "paused", claudeModel: "other" }, seeds);
    expect(s.revision).toBe(3);
    expect(s.mode).toBe("paused");
    expect(s.claudeModel).toBe("other");
    expect(s.imageSource).toBe("reuse");
    expect(s.tickerSource).toBe("punchline");
    expect(resolveSettings({ tickerSource: "company", nameSource: "phrase" }, seeds)).toMatchObject({
      tickerSource: "company",
      nameSource: "phrase",
      pairSource: "rule",
    });
    expect(() => resolveSettings({ mode: "sideways" }, seeds)).toThrow();
    expect(() => resolveSettings({ tickerSource: "judge" }, seeds)).toThrow();
    expect(() => resolveSettings({ reuseImageTimeoutMs: -1 }, seeds)).toThrow();
  });

  it("writes a patch, bumps the revision, and round-trips", async () => {
    const at = new Date("2026-09-19T12:00:00Z");
    const written = await writeSettings(dir, { imageSource: "cached", reuseMinAthMcap: 10 }, 0, seeds, () => at);
    expect(written.revision).toBe(1);
    expect(written.updatedAt).toBe(at.toISOString());
    expect(written.imageSource).toBe("cached");
    const read = await readSettings(dir, seeds);
    expect(read.exists).toBe(true);
    expect(read.settings).toEqual(written);
    const again = await writeSettings(dir, { mode: "paused" }, 1, seeds);
    expect(again.revision).toBe(2);
    expect(again.imageSource).toBe("cached");
    expect(again.mode).toBe("paused");
  });

  it("refuses a write against a revision that is no longer current", async () => {
    await writeSettings(dir, { mode: "paused" }, 0, seeds);
    await expect(writeSettings(dir, { mode: "dry-run" }, 0, seeds)).rejects.toBeInstanceOf(SettingsConflict);
    const read = await readSettings(dir, seeds);
    expect(read.settings.mode).toBe("paused");
  });

  it("rejects unknown or invalid patch fields before touching the file", async () => {
    await expect(writeSettings(dir, { bogus: 1 } as never, 0, seeds)).rejects.toThrow();
    await expect(writeSettings(dir, { mode: "sideways" } as never, 0, seeds)).rejects.toThrow();
    expect((await readSettings(dir, seeds)).exists).toBe(false);
  });

  it("carries keys it does not know through a write, so builds with different schemas share the file", async () => {
    await writeFile(settingsFile(dir), JSON.stringify({ version: 1, revision: 4, futureKnob: { keep: true } }), "utf8");
    await writeSettings(dir, { mode: "paused" }, 4, seeds);
    const raw = JSON.parse(await readFile(settingsFile(dir), "utf8")) as Record<string, unknown>;
    expect(raw["futureKnob"]).toEqual({ keep: true });
    expect(raw["revision"]).toBe(5);
  });

  it("throws on a malformed file so the caller can keep the previous settings", async () => {
    await writeFile(settingsFile(dir), "{ not json", "utf8");
    await expect(readSettings(dir, seeds)).rejects.toThrow();
    await writeFile(settingsFile(dir), JSON.stringify({ mode: 7 }), "utf8");
    await expect(readSettings(dir, seeds)).rejects.toThrow();
  });

  it("applies the global image override only when it is not 'rules'", () => {
    expect(effectiveImageMode({ image: "generate" }, "rules")).toBe("generate");
    expect(effectiveImageMode({ image: "generate" }, "reuse")).toBe("reuse");
    expect(effectiveImageMode({ image: "tweet" }, "cached")).toBe("cached");
  });

  it("resolves live values from plain values or thunks", () => {
    expect(live(3)).toBe(3);
    let n = 1;
    const thunk = () => n;
    expect(live(thunk)).toBe(1);
    n = 2;
    expect(live(thunk)).toBe(2);
  });
});
