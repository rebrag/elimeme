import { useEffect, useState } from "react";
import type { TweetView } from "../../../src/dashboard/types.js";
import { api, ApiClientError } from "../api/client.js";

export type TweetDetailStatus = "idle" | "loading" | "ok" | "missing" | "error";

export interface TweetDetailState {
  status: TweetDetailStatus;
  /** The post in full once fetched; null until then, or when X will not serve it. */
  tweet: TweetView | null;
}

/** Posts do not change, so each id is asked for once per page load, whatever opens the preview. */
const cache = new Map<string, Promise<TweetView | null>>();

function load(id: string): Promise<TweetView | null> {
  let pending = cache.get(id);
  if (!pending) {
    pending = api.tweet(id).catch((err: unknown) => {
      if (err instanceof ApiClientError && err.status === 404) return null;
      // A failed fetch is not remembered: the next preview tries again.
      cache.delete(id);
      throw err;
    });
    cache.set(id, pending);
  }
  return pending;
}

/**
 * The post in full from the dashboard (which asks X once and keeps it): the counts, the blue check and the quoted
 * or answered post. Nothing is fetched while `id` is null.
 */
export function useTweetDetail(id: string | null): TweetDetailState {
  const [state, setState] = useState<TweetDetailState & { id: string | null }>({
    id: null,
    status: "idle",
    tweet: null,
  });
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    load(id)
      .then((tweet) => {
        if (!cancelled) setState({ id, status: tweet ? "ok" : "missing", tweet });
      })
      .catch(() => {
        if (!cancelled) setState({ id, status: "error", tweet: null });
      });
    return () => {
      cancelled = true;
    };
  }, [id]);
  if (!id) return { status: "idle", tweet: null };
  // A change of id shows nothing from the previous post while the new one loads.
  if (state.id !== id) return { status: "loading", tweet: null };
  return { status: state.status, tweet: state.tweet };
}
