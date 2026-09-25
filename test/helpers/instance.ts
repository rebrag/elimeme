import type { InstanceRecord } from "../../src/dashboard/types.js";

/** A complete registry record with sensible blanks, for tests. */
export function record(over: Partial<InstanceRecord>): InstanceRecord {
  const at = new Date().toISOString();
  return {
    version: 1,
    instanceId: "i-1",
    launchId: null,
    pid: 100,
    startedAt: at,
    heartbeatAt: at,
    phase: "running",
    cwd: "C:/repo",
    stateDir: "C:/repo/state",
    rulesFile: "C:/repo/rules.yaml",
    cacheDir: "C:/repo/cache",
    logFile: null,
    wallet: "0xabc",
    envLive: false,
    mode: "dry-run",
    effectiveMode: "dry-run",
    pairSource: "rule",
    tickerSource: "punchline",
    nameSource: "around-ticker",
    imageSource: "reuse",
    reuseMissPolicy: "skip",
    settings: { revision: 0, appliedAt: null, error: null, liveRefused: null },
    rules: { file: "C:/repo/rules.yaml", mtimeMs: null, count: 0, valid: true, error: null, loadedAt: null },
    feed: {
      connected: false,
      connectedAt: null,
      lastEventAt: null,
      lastTweetAt: null,
      handles: [],
      tracking: { checkedAt: null, untracked: [], error: null },
    },
    inFlight: 0,
    recentTweets: [],
    checks: [],
    lastError: null,
    build: { sha: null, shortSha: null, branch: null, dirty: null, worktree: null, packageVersion: "0.1.0" },
    ...over,
  };
}
