import { useEffect, useState } from "react";
import type { SpendRange, SpendView } from "../../../src/dashboard/types.js";
import { api } from "../api/client.js";

const POLL_MS = 15_000;

export interface SpendState {
  view: SpendView | null;
  /** The view on screen is for another range; the one asked for is on its way. */
  loading: boolean;
  error: string | null;
}

/** The Credits view for one range, polled while mounted and the tab is visible; the last good view survives errors. */
export function useSpend(range: SpendRange): SpendState {
  const [view, setView] = useState<SpendView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let inflight: AbortController | null = null;
    const load = () => {
      if (document.hidden) return;
      inflight?.abort();
      const ctrl = new AbortController();
      inflight = ctrl;
      api
        .spend(range, ctrl.signal)
        .then((next) => {
          if (!alive || ctrl.signal.aborted) return;
          setView(next);
          setError(null);
        })
        .catch((err: unknown) => {
          if (!alive || ctrl.signal.aborted) return;
          setError(err instanceof Error ? err.message : String(err));
        });
    };
    load();
    const timer = setInterval(load, POLL_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      alive = false;
      inflight?.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [range]);

  return { view, loading: view?.range !== range, error };
}
