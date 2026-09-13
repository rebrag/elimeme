import type { StateStore } from "../store/state.js";

export interface GuardConfig {
  live: boolean;
  cooldownMinutes: number;
  ruleCooldownMinutes: number;
  /** Optional global caps; undefined disables. */
  maxPerHour?: number | undefined;
  maxPerDay?: number | undefined;
}

export interface GuardRequest {
  handle: string;
  ruleId: string;
  /** Per-author cooldown; defaults to the config value. */
  cooldownMinutes?: number | undefined;
  /** Per-rule cooldown; defaults to the config value. */
  ruleCooldownMinutes?: number | undefined;
}

export type GuardVerdict = { ok: true } | { ok: false; reason: string };

export class Guard {
  constructor(
    private readonly cfg: GuardConfig,
    private readonly store: StateStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get live(): boolean {
    return this.cfg.live;
  }

  check(req: GuardRequest): GuardVerdict {
    const now = this.now();
    const minutesSince = (d: Date | undefined) => (d ? (now.getTime() - d.getTime()) / 60_000 : Infinity);

    const handleCooldown = req.cooldownMinutes ?? this.cfg.cooldownMinutes;
    const sinceHandle = minutesSince(this.store.lastLaunchAt(req.handle));
    if (sinceHandle < handleCooldown) {
      return {
        ok: false,
        reason: `cooldown: @${req.handle} launched ${sinceHandle.toFixed(1)}m ago (< ${handleCooldown}m)`,
      };
    }

    const ruleCooldown = req.ruleCooldownMinutes ?? this.cfg.ruleCooldownMinutes;
    const sinceRule = minutesSince(this.store.lastRuleLaunchAt(req.ruleId));
    if (sinceRule < ruleCooldown) {
      return {
        ok: false,
        reason: `rule cooldown: ${req.ruleId} launched ${sinceRule.toFixed(1)}m ago (< ${ruleCooldown}m)`,
      };
    }

    if (this.cfg.maxPerHour !== undefined || this.cfg.maxPerDay !== undefined) {
      const successes = this.store.launches.filter((l) => !l.error && !l.dryRun);
      const inWindow = (ms: number) =>
        successes.filter((l) => now.getTime() - new Date(l.finishedAt).getTime() < ms).length;
      if (this.cfg.maxPerHour !== undefined && inWindow(3_600_000) >= this.cfg.maxPerHour) {
        return { ok: false, reason: `global cap: ${this.cfg.maxPerHour}/hour reached` };
      }
      if (this.cfg.maxPerDay !== undefined && inWindow(86_400_000) >= this.cfg.maxPerDay) {
        return { ok: false, reason: `global cap: ${this.cfg.maxPerDay}/day reached` };
      }
    }
    return { ok: true };
  }
}
