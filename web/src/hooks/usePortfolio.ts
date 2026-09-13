import { useSyncExternalStore } from "react";
import type { Portfolio } from "../../../src/dashboard/types.js";
import { api } from "../api/client.js";

const POLL_MS = 15_000;

export interface PortfolioSnapshot {
  data: Portfolio | null;
  error: string | null;
  loading: boolean;
  refreshing: boolean;
  updatedAt: number | null;
}

export interface PortfolioState extends PortfolioSnapshot {
  refresh: () => Promise<void>;
}

/**
 * One poller for the whole page. It runs while at least one component subscribes and the tab is visible,
 * keeps the last good data across errors, and exposes a manual refresh that bypasses the server cache.
 */
class PortfolioPoller {
  private snapshot: PortfolioSnapshot = { data: null, error: null, loading: true, refreshing: false, updatedAt: null };
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private inflight: AbortController | null = null;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.start();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.stop();
    };
  };

  readonly getSnapshot = (): PortfolioSnapshot => this.snapshot;

  readonly refresh = async (): Promise<void> => {
    this.set({ refreshing: true });
    try {
      await this.load(true);
    } finally {
      this.set({ refreshing: false });
    }
  };

  private set(patch: Partial<PortfolioSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const l of this.listeners) l();
  }

  private readonly onVisibility = (): void => {
    if (document.hidden) this.stopTimer();
    else {
      void this.load(false);
      this.startTimer();
    }
  };

  private start(): void {
    void this.load(false);
    this.startTimer();
    document.addEventListener("visibilitychange", this.onVisibility);
  }

  private stop(): void {
    this.stopTimer();
    this.inflight?.abort();
    document.removeEventListener("visibilitychange", this.onVisibility);
  }

  private startTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.load(false), POLL_MS);
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async load(fresh: boolean): Promise<void> {
    this.inflight?.abort();
    const ctrl = new AbortController();
    this.inflight = ctrl;
    try {
      const data = await api.portfolio(fresh, ctrl.signal);
      if (ctrl.signal.aborted) return;
      this.set({ data, error: null, loading: false, updatedAt: Date.now() });
    } catch (err) {
      if (ctrl.signal.aborted) return;
      this.set({ error: err instanceof Error ? err.message : String(err), loading: false });
    }
  }
}

export const portfolioPoller = new PortfolioPoller();

export function usePortfolio(): PortfolioState {
  const snapshot = useSyncExternalStore(portfolioPoller.subscribe, portfolioPoller.getSnapshot);
  return { ...snapshot, refresh: portfolioPoller.refresh };
}
