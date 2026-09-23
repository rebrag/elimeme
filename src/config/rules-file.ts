/**
 * Where a wallet's rules live. They belong to the hot wallet, not to a checkout: every checkout and worktree that
 * runs with the same key reads and edits one file under ELIMEME_HOME, git never sees it, and a fresh clone gets the
 * committed starter set on first run.
 */
import { constants } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The committed starter set a new account is seeded from. */
export const RULES_TEMPLATE = join(repoRoot, "rules.example.yaml");

/** Where rules lived before they moved to the account: the checkout's own file, copied once if it is there. */
export const LEGACY_RULES_FILE = join(repoRoot, "rules.yaml");

/** One wallet's own directory under the machine-wide home. */
export function accountDir(home: string, address: string): string {
  return join(home, "accounts", address.toLowerCase());
}

/** The rules file in force: `RULES_FILE` when set (scratch runs, tests), else the wallet's own. Always absolute. */
export function resolveRulesFile(env: {
  RULES_FILE?: string | undefined;
  ELIMEME_HOME: string;
  HOT_WALLET_PRIVATE_KEY: Hex;
}): string {
  if (env.RULES_FILE) return resolve(env.RULES_FILE);
  const { address } = privateKeyToAccount(env.HOT_WALLET_PRIVATE_KEY);
  return resolve(accountDir(env.ELIMEME_HOME, address), "rules.yaml");
}

export type RulesSeed = "existing" | "legacy" | "template";

/**
 * Makes sure `file` exists, seeding it from the legacy checkout file when there is one, else from the template.
 * An existing file is never touched. The copy is exclusive, so a bot and a dashboard starting together cannot
 * overwrite each other: whichever comes second finds the file there. Returns where the file came from.
 */
export async function ensureRulesFile(
  file: string,
  sources: { legacy?: string; template?: string } = {},
): Promise<RulesSeed> {
  const legacy = sources.legacy ?? LEGACY_RULES_FILE;
  const template = sources.template ?? RULES_TEMPLATE;
  await mkdir(dirname(file), { recursive: true });
  for (const [seed, from] of [
    ["legacy", legacy],
    ["template", template],
  ] as const) {
    if (resolve(from) === resolve(file)) continue;
    try {
      await copyFile(from, file, constants.COPYFILE_EXCL);
      return seed;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EEXIST") return "existing";
      if (code !== "ENOENT") throw err;
      // ENOENT: this source is missing (no legacy file in a fresh clone); try the next one.
    }
  }
  throw new Error(`no rules at ${file}, and neither ${legacy} nor ${template} exists to seed them from`);
}
