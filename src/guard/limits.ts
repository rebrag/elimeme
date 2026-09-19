import type { StateStore } from "../store/state.js";

export interface GuardConfig {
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
  /**
   * The config may be a thunk: the defaults come from rules.yaml, which the bot reloads while running, so every
   * check reads them afresh.
   */
  constructor(
    private readonly cfg: GuardConfig | (() => GuardConfig),
    private readonly store: StateStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  check(req: GuardRequest): GuardVerdict {
    const cfg = typeof this.cfg === "function" ? this.cfg() : this.cfg;
    const now = this.now();
    const minutesSince = (d: Date | undefined) => (d ? (now.getTime() - d.getTime()) / 60_000 : Infinity);

    const handleCooldown = req.cooldownMinutes ?? cfg.cooldownMinutes;
    const sinceHandle = minutesSince(this.store.lastLaunchAt(req.handle));
    if (sinceHandle < handleCooldown) {
      return {
        ok: false,
        reason: `cooldown: @${req.handle} launched ${sinceHandle.toFixed(1)}m ago (< ${handleCooldown}m)`,
      };
    }

    const ruleCooldown = req.ruleCooldownMinutes ?? cfg.ruleCooldownMinutes;
    const sinceRule = minutesSince(this.store.lastRuleLaunchAt(req.ruleId));
    if (sinceRule < ruleCooldown) {
      return {
        ok: false,
        reason: `rule cooldown: ${req.ruleId} launched ${sinceRule.toFixed(1)}m ago (< ${ruleCooldown}m)`,
      };
    }

    if (cfg.maxPerHour !== undefined || cfg.maxPerDay !== undefined) {
      const successes = this.store.launches.filter((l) => !l.error && !l.dryRun);
      const inWindow = (ms: number) =>
        successes.filter((l) => now.getTime() - new Date(l.finishedAt).getTime() < ms).length;
      if (cfg.maxPerHour !== undefined && inWindow(3_600_000) >= cfg.maxPerHour) {
        return { ok: false, reason: `global cap: ${cfg.maxPerHour}/hour reached` };
      }
      if (cfg.maxPerDay !== undefined && inWindow(86_400_000) >= cfg.maxPerDay) {
        return { ok: false, reason: `global cap: ${cfg.maxPerDay}/day reached` };
      }
    }
    return { ok: true };
  }
}
