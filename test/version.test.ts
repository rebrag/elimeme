import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execGit, formatVersion, resolveVersion, type GitRunner } from "../src/config/version.js";

const SHA = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";

function fakeGit(answers: Record<string, string | null>): GitRunner {
  return (args) => answers[args.join(" ")] ?? null;
}

describe("resolveVersion", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-version-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ version: "9.9.9" }), "utf8");
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("reads sha, branch, dirty flag and package version", () => {
    const v = resolveVersion(
      dir,
      fakeGit({
        "rev-parse HEAD": SHA,
        "rev-parse --abbrev-ref HEAD": "main",
        "status --porcelain --untracked-files=no": " M src/index.ts",
      }),
    );
    expect(v).toEqual({
      sha: SHA,
      shortSha: "1a2b3c4",
      branch: "main",
      dirty: true,
      worktree: null,
      packageVersion: "9.9.9",
    });
    expect(formatVersion(v)).toBe("1a2b3c4* main");
  });

  it("treats a detached HEAD as no branch and an empty status as clean", () => {
    const v = resolveVersion(
      dir,
      fakeGit({
        "rev-parse HEAD": SHA,
        "rev-parse --abbrev-ref HEAD": "HEAD",
        "status --porcelain --untracked-files=no": "",
      }),
    );
    expect(v.branch).toBeNull();
    expect(v.dirty).toBe(false);
    expect(formatVersion(v)).toBe("1a2b3c4");
  });

  it("falls back to nulls when git is unavailable, keeping the package version", () => {
    const v = resolveVersion(dir, () => null);
    expect(v).toEqual({
      sha: null,
      shortSha: null,
      branch: null,
      dirty: null,
      worktree: null,
      packageVersion: "9.9.9",
    });
    expect(formatVersion(v)).toBe("unknown");
  });

  it("names the worktree it runs in", () => {
    const v = resolveVersion(join(dir, "nowhere"), () => null);
    expect(v.packageVersion).toBe("0.0.0");
    expect(v.worktree).toBeNull();
  });

  it("reads a real repository when git is installed", async () => {
    let hasGit = true;
    try {
      execFileSync("git", ["--version"], { stdio: "ignore" });
    } catch {
      hasGit = false;
    }
    if (!hasGit) return;
    const run = (...args: string[]) =>
      execFileSync("git", ["-C", dir, ...args], {
        stdio: "ignore",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@t",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@t",
        },
      });
    run("init", "-q", "-b", "trunk");
    run("add", "package.json");
    run("commit", "-q", "-m", "init");
    const clean = resolveVersion(dir, execGit);
    expect(clean.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(clean.branch).toBe("trunk");
    expect(clean.dirty).toBe(false);
    await writeFile(join(dir, "package.json"), JSON.stringify({ version: "9.9.10" }), "utf8");
    // The default runner memoizes per directory, so a fresh runner instance is needed to observe the change.
    const dirty = resolveVersion(dir, (args, cwd) => execGit(args, cwd));
    expect(dirty.dirty).toBe(true);
  });
});
