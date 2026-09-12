import type { StateStore } from "../store/state.js";

export interface GuardConfig {
  live: boolean;
  cooldownMinutes: number;
  /** Optional global caps; undefined disables. */
  maxPerHour?: number | undefined;
  maxPerDay?: number | undefined;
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

  check(handle: string, cooldownMinutes: number = this.cfg.cooldownMinutes): GuardVerdict {
    const now = this.now();
    const last = this.store.lastLaunchAt(handle);
    if (last) {
      const elapsedMin = (now.getTime() - last.getTime()) / 60_000;
      if (elapsedMin < cooldownMinutes) {
        return {
          ok: false,
          reason: `cooldown: @${handle} launched ${elapsedMin.toFixed(1)}m ago (< ${cooldownMinutes}m)`,
        };
      }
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
