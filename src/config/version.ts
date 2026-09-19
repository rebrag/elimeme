/**
 * Which build a process runs, for the dashboard's "is the bot on the same commit as me" check.
 * Read once per working directory from git; every git field is null when git or the repository is unavailable,
 * so a packaged install still reports its package version.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { VersionInfo } from "../dashboard/types.js";
import { worktreeName } from "./ports.js";

export type GitRunner = (args: string[], cwd: string) => string | null;

export function execGit(args: string[], cwd: string): string | null {
  try {
    return execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      timeout: 3000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

function packageVersion(cwd: string): string {
  try {
    const pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

const memo = new Map<string, VersionInfo>();

export function resolveVersion(cwd: string = process.cwd(), git: GitRunner = execGit): VersionInfo {
  if (git === execGit) {
    const hit = memo.get(cwd);
    if (hit) return hit;
  }
  const sha = git(["rev-parse", "HEAD"], cwd) || null;
  const branchOut = sha ? git(["rev-parse", "--abbrev-ref", "HEAD"], cwd) : null;
  const status = sha ? git(["status", "--porcelain", "--untracked-files=no"], cwd) : null;
  const info: VersionInfo = {
    sha,
    shortSha: sha ? sha.slice(0, 7) : null,
    // `HEAD` is what git prints on a detached checkout, which is how Claude Code worktrees are created.
    branch: branchOut && branchOut !== "HEAD" ? branchOut : null,
    dirty: status === null ? null : status.length > 0,
    worktree: worktreeName(cwd),
    packageVersion: packageVersion(cwd),
  };
  if (git === execGit) memo.set(cwd, info);
  return info;
}

/** One-line form for logs: `1a2b3c4* main [worktree-name]`, the star marking uncommitted changes. */
export function formatVersion(v: VersionInfo): string {
  const parts = [`${v.shortSha ?? "unknown"}${v.dirty ? "*" : ""}`];
  if (v.branch) parts.push(v.branch);
  if (v.worktree) parts.push(`[${v.worktree}]`);
  return parts.join(" ");
}
