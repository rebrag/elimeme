/**
 * What a running bot says about itself. index.ts updates it as things happen; the heartbeat snapshots it into the
 * registry every second. Nothing here touches the disk.
 */
import type { BotMode, CheckResult, InstancePhase, InstanceRecord, Settings } from "../dashboard/types.js";

export type InstanceIdentity = Pick<
  InstanceRecord,
  | "instanceId"
  | "launchId"
  | "pid"
  | "startedAt"
  | "cwd"
  | "stateDir"
  | "rulesFile"
  | "cacheDir"
  | "logFile"
  | "wallet"
  | "envLive"
  | "build"
>;

export class BotStatus {
  phase: InstancePhase = "starting";
  mode: BotMode = "dry-run";
  effectiveMode: BotMode = "dry-run";
  imageSource: InstanceRecord["imageSource"] = "rules";
  reuseMissPolicy: InstanceRecord["reuseMissPolicy"] = "fallback";
  settings: InstanceRecord["settings"] = { revision: 0, appliedAt: null, error: null, liveRefused: null };
  rules: InstanceRecord["rules"];
  feed: InstanceRecord["feed"] = { connected: false, connectedAt: null, lastEventAt: null, lastTweetAt: null };
  inFlight = 0;
  checks: CheckResult[] = [];
  lastError: InstanceRecord["lastError"] = null;

  constructor(
    private readonly identity: InstanceIdentity,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.rules = { file: identity.rulesFile, mtimeMs: null, count: 0, valid: true, error: null, loadedAt: null };
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  setPhase(phase: InstancePhase): void {
    this.phase = phase;
  }

  /** Records the settings in force and, separately, whether reading the latest file or going live failed. */
  applySettings(
    settings: Settings,
    effectiveMode: BotMode,
    problems: { error?: string | null; liveRefused?: string | null } = {},
  ): void {
    this.mode = settings.mode;
    this.effectiveMode = effectiveMode;
    this.imageSource = settings.imageSource;
    this.reuseMissPolicy = settings.reuseMissPolicy;
    this.settings = {
      revision: settings.revision,
      appliedAt: this.stamp(),
      error: problems.error ?? null,
      liveRefused: problems.liveRefused ?? null,
    };
  }

  /** The latest settings.json could not be used; what was applied before stays, with the reason attached. */
  settingsRejected(error: string): void {
    this.settings = { ...this.settings, error };
  }

  rulesLoaded(mtimeMs: number | null, count: number): void {
    this.rules = { ...this.rules, mtimeMs, count, valid: true, error: null, loadedAt: this.stamp() };
  }

  rulesRejected(mtimeMs: number | null, error: string): void {
    this.rules = { ...this.rules, mtimeMs, valid: false, error };
  }

  feedConnected(connected: boolean): void {
    const at = this.stamp();
    this.feed = { ...this.feed, connected, connectedAt: connected ? at : this.feed.connectedAt, lastEventAt: at };
  }

  tweetSeen(): void {
    const at = this.stamp();
    this.feed = { ...this.feed, lastEventAt: at, lastTweetAt: at };
  }

  launchStarted(): void {
    this.inFlight += 1;
  }

  launchFinished(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
  }

  failed(message: string): void {
    this.lastError = { at: this.stamp(), message };
  }

  setChecks(checks: CheckResult[]): void {
    this.checks = checks;
  }

  snapshot(): InstanceRecord {
    return {
      version: 1,
      ...this.identity,
      heartbeatAt: this.stamp(),
      phase: this.phase,
      mode: this.mode,
      effectiveMode: this.effectiveMode,
      imageSource: this.imageSource,
      reuseMissPolicy: this.reuseMissPolicy,
      settings: { ...this.settings },
      rules: { ...this.rules },
      feed: { ...this.feed },
      inFlight: this.inFlight,
      checks: this.checks.map((c) => ({ ...c })),
      lastError: this.lastError ? { ...this.lastError } : null,
      build: { ...this.identity.build },
    };
  }
}
