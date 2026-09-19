/**
 * Publishes the bot's status to the registry once a second and watches its control file for a stop request.
 */
import type { Logger } from "../logger.js";
import { HEARTBEAT_MS, readControl, removeInstance, writeInstance, type Control } from "./registry.js";
import type { BotStatus } from "./status.js";

export interface HeartbeatDeps {
  dir: string;
  status: BotStatus;
  /** Called once, with the request, the first time a stop control is seen. */
  onStop: (control: Control) => void;
  log: Logger;
  intervalMs?: number;
}

export interface Heartbeat {
  /** One publish-and-check round; the timer calls this, tests call it directly. */
  tick(): Promise<void>;
  /** Stops the timer and withdraws the instance from the registry. */
  stop(): Promise<void>;
}

export function startHeartbeat(d: HeartbeatDeps): Heartbeat {
  const pid = d.status.snapshot().pid;
  let stopRequested = false;
  let busy = false;
  let stopped = false;

  const tick = async (): Promise<void> => {
    if (busy || stopped) return;
    busy = true;
    try {
      await writeInstance(d.dir, d.status.snapshot());
      if (!stopRequested) {
        const control = await readControl(d.dir, pid);
        if (control?.action === "stop") {
          stopRequested = true;
          d.log.info({ by: control.by, requestedAt: control.requestedAt }, "stop requested through the dashboard");
          d.onStop(control);
        }
      }
    } catch (err) {
      d.log.warn({ err: (err as Error).message }, "heartbeat failed");
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(() => void tick(), d.intervalMs ?? HEARTBEAT_MS);
  timer.unref();

  return {
    tick,
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      try {
        await removeInstance(d.dir, pid);
      } catch (err) {
        d.log.warn({ err: (err as Error).message }, "could not withdraw from the registry");
      }
    },
  };
}
