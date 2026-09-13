import { useCallback, useEffect, useRef, useState } from "react";
import type { ClaimRecord } from "../../../src/dashboard/types.js";
import { api, ApiClientError } from "../api/client.js";

export type ClaimPhase = "idle" | "submitting" | "pending" | "confirmed" | "failed";

export interface ClaimState {
  phase: ClaimPhase;
  claim: ClaimRecord | null;
  error: string | null;
  start: () => Promise<void>;
  reset: () => void;
}

const POLL_MS = 2000;
const CONFIRMED_LINGER_MS = 12_000;

/**
 * Drives one token's claim: POST, then poll the claim record until it settles, then let the caller refresh.
 * A claim that is already pending on the server (e.g. after a reload) is adopted and polled the same way.
 */
export function useClaim(tokenAddress: string, existing: ClaimRecord | null, onSettled: () => void): ClaimState {
  const [phase, setPhase] = useState<ClaimPhase>(existing?.status === "pending" ? "pending" : "idle");
  const [claim, setClaim] = useState<ClaimRecord | null>(existing);
  const [error, setError] = useState<string | null>(null);
  const [adoptedId, setAdoptedId] = useState<string | null>(existing?.id ?? null);
  const settled = useRef(onSettled);
  useEffect(() => {
    settled.current = onSettled;
  }, [onSettled]);

  // A pending claim that arrives from the server (after a reload, or started elsewhere) is adopted during render.
  if (existing?.status === "pending" && existing.id !== adoptedId) {
    setAdoptedId(existing.id);
    setClaim(existing);
    setPhase("pending");
  }

  const claimId = claim?.id ?? null;
  useEffect(() => {
    if (phase !== "pending" || !claimId) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const next = await api.claimStatus(claimId);
        if (cancelled) return;
        setClaim(next);
        if (next.status === "confirmed") {
          setPhase("confirmed");
          settled.current();
        } else if (next.status === "failed") {
          setPhase("failed");
          setError(next.error ?? "Claim failed");
          settled.current();
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    };
    const timer = setInterval(() => void tick(), POLL_MS);
    void tick();
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [phase, claimId]);

  // "Claimed" lingers long enough to be seen, then the button is ready for the next batch of fees.
  useEffect(() => {
    if (phase !== "confirmed") return;
    const timer = setTimeout(() => setPhase("idle"), CONFIRMED_LINGER_MS);
    return () => clearTimeout(timer);
  }, [phase]);

  const start = useCallback(async () => {
    setPhase("submitting");
    setError(null);
    try {
      const { claim: created } = await api.claim(tokenAddress);
      setClaim(created);
      setPhase("pending");
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409 && err.claim) {
        setClaim(err.claim);
        setPhase("pending");
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
      setPhase("failed");
    }
  }, [tokenAddress]);

  const reset = useCallback(() => {
    setPhase("idle");
    setError(null);
  }, []);

  return { phase, claim, error, start, reset };
}
