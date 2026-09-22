import { EventEmitter } from "node:events";

/**
 * Paces every call a process makes to api.long.xyz so the process as a whole never bursts.
 *
 * Cloudflare in front of long.xyz rate-limits by IP with a sliding window and answers the requests over the line
 * with a managed challenge (a 403 a script cannot pass). The dashboard used to trip it on its own: one refresh of
 * a few dozen tokens fired a hundred-odd requests at once, every challenged one was retried twice more, and the
 * retries kept the window full for the next refresh, so the challenge never cleared and the bot's own calls were
 * caught in it too. Now every request takes a token from one bucket per process, and a challenge puts the whole
 * process on hold (longer each time it recurs) instead of each request retrying on its own.
 */
export interface PacerOptions {
  /** Steady request rate the bucket refills at. */
  ratePerSec: number;
  /** How many requests may go out back to back after a quiet spell. */
  burst: number;
  /** First hold after a challenge; doubles per consecutive challenge, up to `maxCooldownMs`. */
  cooldownMs: number;
  maxCooldownMs: number;
  /** A challenge this long after the previous one starts the ladder over. */
  resetAfterMs: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface PacerStats {
  /** Challenges seen since the process started. */
  challenges: number;
  /** When the current hold ends, or null when none is in force. */
  holdUntil: number | null;
  /** How many consecutive challenges the ladder is at. */
  rung: number;
}

export interface CooldownEvent {
  /** How long everything waits. */
  holdMs: number;
  stats: PacerStats;
}

export const DEFAULT_PACER: Omit<PacerOptions, "now" | "sleep"> = {
  ratePerSec: 3,
  burst: 3,
  cooldownMs: 8_000,
  maxCooldownMs: 64_000,
  resetAfterMs: 90_000,
};

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class Pacer extends EventEmitter<{ cooldown: [CooldownEvent] }> {
  private readonly o: PacerOptions;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** The bucket as a timestamp: the earliest moment the next request may be sent. */
  private nextAt = 0;
  private holdUntil = 0;
  private rung = 0;
  private lastChallengeAt = 0;
  private challenges = 0;

  constructor(opts: Partial<PacerOptions> = {}) {
    super();
    this.o = { ...DEFAULT_PACER, ...opts };
    this.now = this.o.now ?? Date.now;
    this.sleep = this.o.sleep ?? defaultSleep;
  }

  /** Resolves when the caller may send: its slot in the bucket, after any hold in force. */
  async acquire(): Promise<void> {
    const interval = 1000 / this.o.ratePerSec;
    for (;;) {
      const now = this.now();
      // The bucket never banks more than `burst` slots of idle time.
      this.nextAt = Math.max(this.nextAt, now - (this.o.burst - 1) * interval);
      const at = Math.max(this.nextAt, this.holdUntil);
      this.nextAt = at + interval;
      if (at > now) await this.sleep(at - now);
      if (this.holdUntil <= this.now()) return;
      // A hold began while this caller waited for its slot: queue again, spaced out behind the hold.
    }
  }

  /**
   * A challenge came back: hold every caller for a while, longer each time it recurs. Returns the hold, so the
   * caller can wait it out and try once more.
   */
  challenged(): number {
    const now = this.now();
    this.challenges += 1;
    // Challenges that land while a hold is already in force are the same episode: requests that were in
    // flight together. Only a challenge after a hold ran out means the hold was too short.
    if (now < this.holdUntil) return this.holdUntil - now;
    this.rung = now - this.lastChallengeAt > this.o.resetAfterMs ? 0 : this.rung + 1;
    this.lastChallengeAt = now;
    const holdMs = Math.min(this.o.maxCooldownMs, this.o.cooldownMs * 2 ** this.rung);
    this.holdUntil = now + holdMs;
    this.emit("cooldown", { holdMs, stats: this.stats });
    return holdMs;
  }

  /** Waits out the hold in force, if any. */
  async wait(): Promise<void> {
    const hold = this.holdUntil - this.now();
    if (hold > 0) await this.sleep(hold);
  }

  get stats(): PacerStats {
    return {
      challenges: this.challenges,
      holdUntil: this.holdUntil > this.now() ? this.holdUntil : null,
      rung: this.rung,
    };
  }
}

/** The one bucket every `LongApi` in the process shares unless given its own. */
export const longApiPacer = new Pacer();

/** Logs each hold the process-wide pacer imposes, so a rate-limit episode is visible in the log. */
export function logPacerHolds(log: { warn: (obj: object, msg: string) => void }, pacer: Pacer = longApiPacer): void {
  pacer.on("cooldown", ({ holdMs, stats }) => {
    log.warn(
      { holdMs, challenges: stats.challenges, rung: stats.rung },
      `long.xyz rate limit hit (Cloudflare challenge); holding every long.xyz call for ${Math.round(holdMs / 1000)}s`,
    );
  });
}
