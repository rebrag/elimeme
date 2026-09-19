import { useSyncExternalStore } from "react";

/**
 * A clock that ticks every few seconds for "3s ago" style labels. Reading the time through a store keeps render
 * pure: the value only changes between ticks, not on every render.
 */
const TICK_MS = 5000;
const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      for (const l of listeners) l();
    }, TICK_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

const getSnapshot = (): number => now;

export function useNow(): number {
  return useSyncExternalStore(subscribe, getSnapshot);
}
