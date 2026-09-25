/**
 * Runtime settings the dashboard edits and the bot hot-reloads: STATE_DIR/settings.json.
 *
 * The file holds what is neither a per-rule choice (rules.yaml) nor a secret (.env): the mode switch, the global
 * image policy, and the tuning knobs that used to live only in .env. When the file is missing the env values seed
 * it, so an installation without the file behaves as before, except for the image policy: the default is the
 * gmgn.ai search with skip-on-miss, which is the experiment this file was introduced for.
 *
 * Every field is optional in the file and unknown keys survive a write, so builds with different schemas can share
 * one file without erasing each other's settings.
 */
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { BotMode, ImageSource, ReuseMissPolicy, Settings, SettingsSeeds } from "../dashboard/types.js";
import { IMAGE_SOURCES, NAME_SOURCES, PAIR_SOURCES, TICKER_SOURCES } from "./decisions.js";
import type { Env } from "./env.js";
import type { ImageMode } from "./rules.js";

export const BOT_MODES = ["live", "dry-run", "paused"] as const satisfies readonly BotMode[];
export const REUSE_MISS_POLICIES = ["skip", "fallback"] as const satisfies readonly ReuseMissPolicy[];

const positiveInt = z.number().int().positive();

const Fields = {
  mode: z.enum(BOT_MODES),
  pairSource: z.enum(PAIR_SOURCES),
  tickerSource: z.enum(TICKER_SOURCES),
  nameSource: z.enum(NAME_SOURCES),
  imageSource: z.enum(IMAGE_SOURCES),
  reuseMissPolicy: z.enum(REUSE_MISS_POLICIES),
  reuseMinAthMcap: z.number().nonnegative(),
  reuseImageTimeoutMs: positiveInt,
  liveImageTimeoutMs: positiveInt,
  generateImageTimeoutMs: positiveInt,
  claudeModel: z.string().trim().min(1),
  imageModel: z.string().trim().min(1),
};

/** A dashboard edit: any subset of the editable fields, nothing else. */
export const SettingsPatchSchema = z.object(Fields).partial().strict();
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

/** The file on disk: every field optional, unknown keys kept. */
export const SettingsFileSchema = z
  .object({
    version: z.literal(1),
    revision: z.number().int().nonnegative(),
    updatedAt: z.string().nullable(),
    ...Fields,
  })
  .partial()
  .loose();
export type SettingsFile = z.infer<typeof SettingsFileSchema>;

const SEED_KEYS = Object.keys(Fields) as (keyof SettingsSeeds)[];

export function seedsFromEnv(env: Env): SettingsSeeds {
  return {
    mode: env.LIVE ? "live" : "dry-run",
    pairSource: env.PAIR_SOURCE,
    tickerSource: env.TICKER_SOURCE,
    nameSource: env.NAME_SOURCE,
    imageSource: env.IMAGE_SOURCE,
    reuseMissPolicy: env.REUSE_MISS_POLICY,
    reuseMinAthMcap: env.REUSE_MIN_ATH_MCAP,
    reuseImageTimeoutMs: env.REUSE_IMAGE_TIMEOUT_MS,
    liveImageTimeoutMs: env.LIVE_IMAGE_TIMEOUT_MS,
    generateImageTimeoutMs: env.IMAGE_GENERATE_TIMEOUT_MS,
    claudeModel: env.CLAUDE_MODEL,
    imageModel: env.IMAGE_MODEL,
  };
}

/** Parses a file's contents and fills every missing field from the seeds. Throws on an invalid file. */
export function resolveSettings(raw: unknown, seeds: SettingsSeeds): Settings {
  const file = SettingsFileSchema.parse(raw);
  const out = { version: 1, revision: file.revision ?? 0, updatedAt: file.updatedAt ?? null, ...seeds } as Settings;
  for (const key of SEED_KEYS) {
    const value = file[key];
    if (value !== undefined) (out as unknown as Record<string, unknown>)[key] = value;
  }
  return out;
}

export function settingsFile(dir: string): string {
  return join(dir, "settings.json");
}

export interface SettingsRead {
  settings: Settings;
  /** False when the file is missing and the seeds are in force. */
  exists: boolean;
  mtimeMs: number | null;
}

async function readRaw(
  file: string,
): Promise<{ raw: Record<string, unknown>; exists: boolean; mtimeMs: number | null }> {
  try {
    const [text, info] = await Promise.all([readFile(file, "utf8"), stat(file)]);
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`${file} must hold a JSON object`);
    }
    return { raw: parsed as Record<string, unknown>, exists: true, mtimeMs: info.mtimeMs };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { raw: {}, exists: false, mtimeMs: null };
    throw err;
  }
}

/** Reads the settings; a missing file yields the seeds at revision 0. A malformed file throws. */
export async function readSettings(dir: string, seeds: SettingsSeeds): Promise<SettingsRead> {
  const { raw, exists, mtimeMs } = await readRaw(settingsFile(dir));
  return { settings: resolveSettings(raw, seeds), exists, mtimeMs };
}

export class SettingsConflict extends Error {
  constructor(
    readonly expected: number,
    readonly actual: number,
  ) {
    super(`settings changed elsewhere (revision ${actual}, expected ${expected}); reload and try again`);
    this.name = "SettingsConflict";
  }
}

/**
 * Applies a patch on top of the file as it is now. The caller states the revision it edited; a different one on
 * disk means someone else saved in between, and the write is refused rather than silently overwriting theirs.
 */
export async function writeSettings(
  dir: string,
  patch: SettingsPatch,
  expectedRevision: number,
  seeds: SettingsSeeds,
  now: () => Date = () => new Date(),
): Promise<Settings> {
  const clean = SettingsPatchSchema.parse(patch);
  const file = settingsFile(dir);
  const { raw } = await readRaw(file);
  const current = typeof raw["revision"] === "number" ? raw["revision"] : 0;
  if (current !== expectedRevision) throw new SettingsConflict(expectedRevision, current);
  const next = { ...raw, ...clean, version: 1, revision: current + 1, updatedAt: now().toISOString() };
  const settings = resolveSettings(next, seeds);
  await mkdir(dir, { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(next, null, 2), "utf8");
  await rename(tmp, file);
  return settings;
}

/** The image mode a launch runs with: the global override, or the rule's own mode when the override is "rules". */
export function effectiveImageMode(rule: { image: ImageMode }, override: ImageSource): ImageMode {
  return override === "rules" ? rule.image : override;
}

/** A value or a thunk that yields the current value; lets services read live settings without knowing about them. */
export type Live<T> = T | (() => T);

export function live<T>(value: Live<T>): T {
  return typeof value === "function" ? (value as () => T)() : value;
}
