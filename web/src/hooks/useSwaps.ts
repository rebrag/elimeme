import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SwapRecord } from "../../../src/dashboard/types.js";
import { api, ApiClientError } from "../api/client.js";

export interface SwapsState {
  swaps: SwapRecord[];
  /** Newest pending swap per token, keyed by lower-cased address. */
  pendingByToken: Map<string, SwapRecord>;
  /** Sells the wallet's whole balance of the token; a swap already in progress for it is adopted instead. */
  sell: (token: string) => Promise<SwapRecord>;
  reload: () => Promise<void>;
}

const POLL_MS = 2000;

function upsert(list: SwapRecord[], record: SwapRecord): SwapRecord[] {
  const i = list.findIndex((s) => s.id === record.id);
  if (i < 0) return [record, ...list];
  const next = list.slice();
  next[i] = record;
  return next;
}

/**
 * The swap history for the whole page. It polls while any swap is pending and reports each one that settles so
 * the owner can refetch balances; `sell` starts a swap and folds the record in without waiting for the next poll.
 */
export function useSwaps(onSettled: (swap: SwapRecord) => void): SwapsState {
  const [swaps, setSwaps] = useState<SwapRecord[]>([]);
  const settled = useRef(onSettled);
  useEffect(() => {
    settled.current = onSettled;
  }, [onSettled]);
  /** Ids seen pending, so the transition to settled fires the callback exactly once. */
  const watched = useRef(new Set<string>());

  const apply = useCallback((next: SwapRecord[]) => {
    for (const s of next) {
      if (s.status === "pending") watched.current.add(s.id);
      else if (watched.current.delete(s.id)) settled.current(s);
    }
    setSwaps(next);
  }, []);

  // State is only touched from the response callback, never synchronously, so effects may call this directly.
  const reload = useCallback(
    () =>
      api
        .swaps()
        .then(apply)
        .catch(() => undefined),
    [apply],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  const anyPending = swaps.some((s) => s.status === "pending");
  useEffect(() => {
    if (!anyPending) return;
    const timer = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(timer);
  }, [anyPending, reload]);

  const sell = useCallback(async (token: string) => {
    let swap: SwapRecord;
    try {
      swap = (await api.startSwap({ token })).swap;
    } catch (err) {
      if (!(err instanceof ApiClientError && err.status === 409 && err.swap)) throw err;
      swap = err.swap;
    }
    watched.current.add(swap.id);
    setSwaps((prev) => upsert(prev, swap));
    return swap;
  }, []);

  const pendingByToken = useMemo(() => {
    const out = new Map<string, SwapRecord>();
    for (const s of swaps) {
      const key = s.tokenAddress.toLowerCase();
      if (s.status === "pending" && !out.has(key)) out.set(key, s);
    }
    return out;
  }, [swaps]);

  return { swaps, pendingByToken, sell, reload };
}
