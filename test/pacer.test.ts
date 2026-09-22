import { describe, expect, it } from "vitest";
import { Pacer, logPacerHolds } from "../src/long/pacer.js";

/** A pacer on a fake clock: sleeping advances time instead of waiting, and every sleep is recorded. */
function build(opts: Partial<ConstructorParameters<typeof Pacer>[0]> = {}) {
  let now = 1_000_000;
  const sleeps: number[] = [];
  const pacer = new Pacer({
    ratePerSec: 4,
    burst: 2,
    cooldownMs: 1000,
    maxCooldownMs: 4000,
    resetAfterMs: 10_000,
    now: () => now,
    sleep: (ms) => {
      sleeps.push(ms);
      now += ms;
      return Promise.resolve();
    },
    ...opts,
  });
  return { pacer, sleeps, clock: () => now, advance: (ms: number) => (now += ms) };
}

describe("Pacer", () => {
  it("lets a burst through and then spaces requests at the rate", async () => {
    const { pacer, sleeps } = build();
    for (let i = 0; i < 6; i++) await pacer.acquire();
    // Two go at once (the burst), then one every 250ms.
    expect(sleeps).toEqual([250, 250, 250, 250]);
  });

  it("banks at most the burst while idle", async () => {
    const { pacer, sleeps, advance } = build();
    await pacer.acquire();
    advance(60_000);
    for (let i = 0; i < 4; i++) await pacer.acquire();
    expect(sleeps).toEqual([250, 250]);
  });

  it("holds everyone after a challenge, doubling per consecutive challenge up to the cap", async () => {
    const { pacer, sleeps, clock } = build();
    const events: number[] = [];
    pacer.on("cooldown", (e) => events.push(e.holdMs));
    expect(pacer.challenged()).toBe(1000);
    expect(pacer.stats).toEqual({ challenges: 1, holdUntil: clock() + 1000, rung: 0 });
    await pacer.acquire();
    expect(sleeps).toEqual([1000]);
    expect(pacer.stats.holdUntil).toBeNull();

    // The next challenges climb the ladder: 2s, 4s, then capped at 4s.
    expect(pacer.challenged()).toBe(2000);
    await pacer.wait();
    expect(pacer.challenged()).toBe(4000);
    await pacer.wait();
    expect(pacer.challenged()).toBe(4000);
    expect(events).toEqual([1000, 2000, 4000, 4000]);
    expect(pacer.stats.rung).toBe(3);
  });

  it("treats challenges during a hold as one episode, and starts the ladder over after a quiet spell", () => {
    const { pacer, advance } = build();
    const events: number[] = [];
    pacer.on("cooldown", (e) => events.push(e.holdMs));
    expect(pacer.challenged()).toBe(1000);
    advance(400);
    // Four requests in flight together all came back challenged: still the first hold, not the ladder's fourth.
    expect(pacer.challenged()).toBe(600);
    expect(pacer.challenged()).toBe(600);
    expect(pacer.stats).toEqual({ challenges: 3, holdUntil: 1_000_000 + 1000, rung: 0 });
    expect(events).toEqual([1000]);
    advance(20_000);
    expect(pacer.challenged()).toBe(1000);
    expect(pacer.stats.rung).toBe(0);
  });

  it("re-queues a caller whose slot was overtaken by a hold", async () => {
    let now = 0;
    const pending: (() => void)[] = [];
    const pacer = new Pacer({
      ratePerSec: 1,
      burst: 1,
      cooldownMs: 5000,
      now: () => now,
      sleep: (ms) =>
        new Promise((resolve) => {
          pending.push(() => {
            now += ms;
            resolve();
          });
        }),
    });
    await pacer.acquire();
    const second = pacer.acquire();
    // Before the second caller's 1s slot elapses, a challenge lands.
    pacer.challenged();
    pending.shift()!();
    await Promise.resolve();
    // It went back to the queue and now waits for the hold, not the old slot.
    expect(pending).toHaveLength(1);
    pending.shift()!();
    await second;
    expect(now).toBeGreaterThanOrEqual(5000);
  });

  it("logs one warning per hold", () => {
    const { pacer } = build();
    const lines: string[] = [];
    logPacerHolds({ warn: (_obj, msg) => lines.push(msg) }, pacer);
    pacer.challenged();
    expect(lines).toEqual(["long.xyz rate limit hit (Cloudflare challenge); holding every long.xyz call for 1s"]);
  });
});
