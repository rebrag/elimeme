import { useCallback, useState } from "react";
import type { BotOverview } from "../../../src/dashboard/types.js";
import { api, ApiClientError } from "../api/client.js";
import { Poller, usePoller, type PollState } from "./poller.js";

/** Status is a cheap file read on the server, so it can be polled often enough to follow a start or stop. */
const POLL_MS = 3000;

export const botPoller = new Poller<BotOverview>((_fresh, signal) => api.bot(signal), POLL_MS);

export type BotAction = "start" | "stop" | "restart" | "kill" | "forget";

export interface ActionFailure {
  action: BotAction;
  message: string;
  logTail: string[] | null;
}

export interface BotState extends PollState<BotOverview> {
  /** The action in progress, if any; buttons disable while one runs. */
  busy: BotAction | null;
  failure: ActionFailure | null;
  dismissFailure: () => void;
  start: () => Promise<void>;
  stop: (pid: number) => Promise<void>;
  restart: () => Promise<void>;
  kill: (pid: number) => Promise<void>;
  forget: (pid: number) => Promise<void>;
}

export function useBot(): BotState {
  const poll = usePoller(botPoller);
  const [busy, setBusy] = useState<BotAction | null>(null);
  const [failure, setFailure] = useState<ActionFailure | null>(null);

  const run = useCallback(async (action: BotAction, fn: () => Promise<unknown>) => {
    setBusy(action);
    setFailure(null);
    try {
      await fn();
    } catch (err) {
      setFailure({
        action,
        message: err instanceof Error ? err.message : String(err),
        logTail: err instanceof ApiClientError && err.logTail ? err.logTail : null,
      });
    } finally {
      setBusy(null);
      void botPoller.refresh();
    }
  }, []);

  return {
    ...poll,
    busy,
    failure,
    dismissFailure: useCallback(() => setFailure(null), []),
    start: useCallback(() => run("start", () => api.startBot()), [run]),
    stop: useCallback((pid: number) => run("stop", () => api.stopBot(pid)), [run]),
    restart: useCallback(() => run("restart", () => api.restartBot()), [run]),
    kill: useCallback((pid: number) => run("kill", () => api.killBot(pid)), [run]),
    forget: useCallback((pid: number) => run("forget", () => api.forgetBot(pid)), [run]),
  };
}
