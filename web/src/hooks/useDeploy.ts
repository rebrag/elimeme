import { useCallback, useEffect, useRef, useState } from "react";
import type { DeployRecord, DeployRequest } from "../../../src/dashboard/types.js";
import { api, ApiClientError } from "../api/client.js";

export type DeployPhase = "idle" | "submitting" | "pending" | "confirmed" | "failed";

export interface DeployState {
  phase: DeployPhase;
  deploy: DeployRecord | null;
  error: string | null;
  start: (req: DeployRequest) => Promise<void>;
  reset: () => void;
}

const POLL_MS = 2000;

/**
 * Drives one manual deploy: POST, then poll the record until it settles, then let the caller refresh. A launch of
 * the same ticker already pending on the server is adopted and polled the same way.
 */
export function useDeploy(onSettled: (deploy: DeployRecord) => void): DeployState {
  const [phase, setPhase] = useState<DeployPhase>("idle");
  const [deploy, setDeploy] = useState<DeployRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const settled = useRef(onSettled);
  useEffect(() => {
    settled.current = onSettled;
  }, [onSettled]);

  const deployId = deploy?.id ?? null;
  useEffect(() => {
    if (phase !== "pending" || !deployId) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const next = await api.deployStatus(deployId);
        if (cancelled) return;
        setDeploy(next);
        if (next.status === "confirmed") {
          setPhase("confirmed");
          settled.current(next);
        } else if (next.status === "failed") {
          setPhase("failed");
          setError(next.error ?? "Deploy failed");
          settled.current(next);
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
  }, [phase, deployId]);

  const start = useCallback(async (req: DeployRequest) => {
    setPhase("submitting");
    setError(null);
    try {
      const { deploy: created } = await api.startDeploy(req);
      setDeploy(created);
      setPhase("pending");
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409 && err.deploy) {
        setDeploy(err.deploy);
        setPhase("pending");
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
      setPhase("failed");
    }
  }, []);

  const reset = useCallback(() => {
    setPhase("idle");
    setDeploy(null);
    setError(null);
  }, []);

  return { phase, deploy, error, start, reset };
}
