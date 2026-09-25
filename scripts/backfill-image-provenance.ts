/**
 * Fills in how past reuse launches got their pictures, from the bot's logs, so the dashboard can show it.
 * Launches recorded before 2026-09-24 did not keep it. Only reuse hits can be rebuilt (see src/store/backfill-image.ts).
 *
 *   npm run backfill-images -- --dry-run                      # show what would change
 *   npm run backfill-images                                   # write state/state.json (bot must be stopped)
 *   npm run backfill-images -- --state-dir state --log a.log --log b.log
 *
 * Default logs: <state-dir>/bot.log plus every .claude/worktrees/<name>/state/bot.log under the current directory.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { LaunchImage } from "../src/dashboard/types.js";
import { isAlive } from "../src/runtime/registry.js";
import { backfillImages, reusePicksFromLog } from "../src/store/backfill-image.js";
import { StateStore } from "../src/store/state.js";

function args(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => {
    if (a === `--${name}` && process.argv[i + 1]) out.push(process.argv[i + 1] as string);
  });
  return out;
}

function defaultLogs(stateDir: string): string[] {
  const logs = [join(stateDir, "bot.log")];
  const worktrees = join(".claude", "worktrees");
  if (existsSync(worktrees)) {
    for (const name of readdirSync(worktrees)) logs.push(join(worktrees, name, "state", "bot.log"));
  }
  return logs.filter((f) => existsSync(f));
}

/** The live bot rewrites state.json on every tweet; writing alongside it would lose one side's changes. */
function runningBot(stateDir: string): number | null {
  try {
    const pid = Number(readFileSync(join(stateDir, "bot.lock"), "utf8").trim());
    return Number.isInteger(pid) && isAlive(pid) ? pid : null;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const stateDir = args("state-dir")[0] ?? "state";
  const dryRun = process.argv.includes("--dry-run");
  const logs = args("log").length > 0 ? args("log") : defaultLogs(stateDir);
  if (logs.length === 0) {
    console.error(`no bot logs found (looked for ${join(stateDir, "bot.log")} and worktree logs); pass --log`);
    process.exitCode = 1;
    return;
  }

  const picks = new Map<string, LaunchImage>();
  for (const file of logs) {
    const found = reusePicksFromLog(readFileSync(file, "utf8"));
    console.log(`${file}: ${found.size} reuse picks`);
    for (const [id, image] of found) picks.set(id, image);
  }

  const store = new StateStore(stateDir);
  await store.load();
  const { launches, filled } = backfillImages(store.launches, picks);
  for (const l of filled) {
    const b = l.image?.reuse?.borrowed;
    console.log(
      `  ${l.ticker.padEnd(16)} ${l.name.padEnd(28)} <- ${b?.tier} match: $${b?.symbol} ${b?.name} (${b?.chain})`,
    );
  }
  console.log(`${filled.length} of ${launches.length} launches get their picture's provenance`);
  if (dryRun || filled.length === 0) {
    if (dryRun) console.log("dry run: nothing written");
    return;
  }

  const pid = runningBot(stateDir);
  if (pid !== null) {
    console.error(`the bot is running (pid ${pid}) and rewrites ${join(stateDir, "state.json")}; stop it first`);
    process.exitCode = 1;
    return;
  }
  store.replaceLaunches(launches);
  await store.flush();
  console.log(`wrote ${join(stateDir, "state.json")}`);
}

await main();
