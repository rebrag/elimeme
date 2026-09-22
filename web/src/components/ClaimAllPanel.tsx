import { useEffect, useRef, useState } from "react";
import type { ClaimRecord, Portfolio } from "../../../src/dashboard/types.js";
import { api, ApiClientError } from "../api/client.js";
import { claimableRows, claimGasUsd, DUST_USD, type ClaimableRow } from "../lib/claims.js";
import { formatUnits, formatUsd } from "../lib/format.js";
import { CheckIcon } from "./Icons.js";
import { Modal } from "./Modal.js";

interface Props {
  portfolio: Portfolio;
  /** The dashboard's claim history, newest first, so a claim already confirming is shown rather than sent twice. */
  claims: ClaimRecord[];
  explorerBase: string;
  /** Called after the claims are sent and again once they settle, so the owner refetches fees and balances. */
  onProgress: () => void;
  onClose: () => void;
}

type RowState =
  | { phase: "idle" }
  | { phase: "sending" }
  | { phase: "confirming"; claim: ClaimRecord }
  | { phase: "confirmed"; claim: ClaimRecord }
  | { phase: "failed"; error: string; claim: ClaimRecord | null };

const POLL_MS = 2000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function keyOf(r: ClaimableRow): string {
  return r.token.address.toLowerCase();
}

/**
 * Claims the creator fees of every launched token in one place. The list is a snapshot of what was claimable
 * when the panel opened; each ticked token gets its own transaction, sent one after another through the
 * dashboard's wallet queue, and the rows follow the claims until they confirm.
 */
export function ClaimAllPanel({ portfolio, claims, explorerBase, onProgress, onClose }: Props) {
  const [rows] = useState(() => claimableRows(portfolio, claims));
  const [selected, setSelected] = useState<Set<string>>(() => new Set(rows.filter((r) => r.preselected).map(keyOf)));
  const [states, setStates] = useState<Map<string, RowState>>(
    () => new Map(rows.filter((r) => r.pending).map((r) => [keyOf(r), { phase: "confirming", claim: r.pending! }])),
  );
  const [running, setRunning] = useState(false);
  // Closing the panel stops the polling; the claims themselves carry on server-side and the cards adopt them.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const ethUsd = portfolio.summary.ethUsd;
  const stateOf = (r: ClaimableRow): RowState => states.get(keyOf(r)) ?? { phase: "idle" };
  const setState = (key: string, state: RowState) => setStates((prev) => new Map(prev).set(key, state));
  const busy = (r: ClaimableRow) => {
    const phase = stateOf(r).phase;
    return phase === "sending" || phase === "confirming" || phase === "confirmed";
  };
  const selectable = rows.filter((r) => !busy(r));
  const targets = selectable.filter((r) => selected.has(keyOf(r)));
  const totalUsd = targets.reduce<number | null>((sum, r) => (sum === null || r.usd === null ? null : sum + r.usd), 0);
  const gasUsd = claimGasUsd(targets.length, ethUsd);

  const toggle = (r: ClaimableRow) =>
    setSelected((prev) => {
      const next = new Set(prev);
      const key = keyOf(r);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  /** Sends one claim per row, then follows every claim in flight (these and any found running) until it settles. */
  const run = async (batch: ClaimableRow[]) => {
    setRunning(true);
    const inFlight = new Map<string, string>();
    for (const [key, state] of states) if (state.phase === "confirming") inFlight.set(key, state.claim.id);
    for (const r of batch) {
      if (!alive.current) return;
      const key = keyOf(r);
      setState(key, { phase: "sending" });
      try {
        const { claim } = await api.claim(r.token.address);
        setState(key, { phase: "confirming", claim });
        inFlight.set(key, claim.id);
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 409 && err.claim) {
          setState(key, { phase: "confirming", claim: err.claim });
          inFlight.set(key, err.claim.id);
        } else {
          setState(key, { phase: "failed", error: err instanceof Error ? err.message : String(err), claim: null });
        }
      }
    }
    onProgress();
    while (alive.current && inFlight.size > 0) {
      await sleep(POLL_MS);
      await Promise.all(
        [...inFlight].map(async ([key, id]) => {
          try {
            const next = await api.claimStatus(id);
            if (next.status === "confirmed") {
              setState(key, { phase: "confirmed", claim: next });
              inFlight.delete(key);
            } else if (next.status === "failed") {
              setState(key, { phase: "failed", error: next.error ?? "Claim failed", claim: next });
              inFlight.delete(key);
            }
          } catch {
            /* a missed poll is retried on the next tick */
          }
        }),
      );
    }
    if (!alive.current) return;
    setRunning(false);
    onProgress();
  };

  const txLink = (claim: ClaimRecord | null) =>
    claim?.txHash ? (
      <a className="claim__tx" href={`${explorerBase}/tx/${claim.txHash}`} target="_blank" rel="noopener noreferrer">
        view tx
      </a>
    ) : null;

  return (
    <Modal
      title="Claim creator fees"
      className="convert"
      onClose={onClose}
      intro={
        <p className="modal__intro">
          Every coin the bot launched pays its creator fees into its pool. This sends one claim transaction per ticked
          coin from the hot wallet, one after another. Fees arrive as the coin plus its stock token; Convert to ETH
          turns them into gas money.
        </p>
      }
    >
      <div className="convert__body">
        {rows.length === 0 ? (
          <p className="convert__empty">Nothing to claim: no pool holds fees for this wallet right now.</p>
        ) : (
          <div className="table-wrap">
            <table className="table convert__table">
              <thead>
                <tr>
                  <th />
                  <th>Coin</th>
                  <th>Claimable</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const key = keyOf(r);
                  const state = stateOf(r);
                  const fees = r.token.fees!;
                  const raw = `${formatUnits(fees.unclaimedToken, 18, { compact: true })} ${r.token.ticker} + ${formatUnits(fees.unclaimedNumeraire, r.token.pair.decimals)} ${r.token.pair.symbol}`;
                  return (
                    <tr key={key} data-address={r.token.address}>
                      <td className="claimall__tick">
                        <label className="check" title={busy(r) ? "Already claiming" : "Include this coin"}>
                          <input
                            type="checkbox"
                            checked={selected.has(key) && !busy(r)}
                            disabled={busy(r) || running}
                            onChange={() => toggle(r)}
                            aria-label={`Claim ${r.token.ticker}`}
                          />
                        </label>
                      </td>
                      <td>
                        <span className="convert__asset">
                          <span className="mono convert__symbol">${r.token.ticker}</span>
                          <span className="badge badge--pair" title={`Paired with ${r.token.pair.name}`}>
                            {r.token.pair.symbol}
                          </span>
                        </span>
                      </td>
                      <td>
                        <span className="convert__quote">
                          <span className="mono">{formatUsd(r.usd)}</span>
                          <span className="convert__quote-sub" title={raw}>
                            {raw}
                          </span>
                        </span>
                      </td>
                      <td>
                        {state.phase === "sending" ? (
                          <span className="convert__status">
                            <span className="spinner spinner--light" aria-hidden="true" /> Sending…
                          </span>
                        ) : state.phase === "confirming" ? (
                          <span className="convert__status">
                            <span className="spinner spinner--light" aria-hidden="true" /> Confirming…{" "}
                            {txLink(state.claim)}
                          </span>
                        ) : state.phase === "confirmed" ? (
                          <span className="convert__status convert__status--ok">
                            <CheckIcon /> Claimed {txLink(state.claim)}
                          </span>
                        ) : state.phase === "failed" ? (
                          <span className="convert__status convert__status--error" role="alert" title={state.error}>
                            {state.error} {txLink(state.claim)}
                          </span>
                        ) : r.usd !== null && r.usd < DUST_USD ? (
                          <span
                            className="convert__status muted"
                            title={`Under ${formatUsd(DUST_USD)}: gas would eat most of it`}
                          >
                            dust
                          </span>
                        ) : (
                          <span className="convert__status muted">ready</span>
                        )}
                      </td>
                      <td className="convert__action">
                        {state.phase === "failed" && (
                          <button
                            className="btn btn--primary btn--sm"
                            disabled={running}
                            onClick={() => void run([r])}
                            title="Send this claim again"
                          >
                            Retry
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <footer className="convert__foot">
          <div className="claimall__select">
            <button
              className="btn btn--ghost btn--sm"
              disabled={running || selectable.length === 0}
              onClick={() =>
                setSelected(targets.length === selectable.length ? new Set() : new Set(selectable.map(keyOf)))
              }
            >
              {targets.length === selectable.length && selectable.length > 0 ? "Select none" : "Select all"}
            </button>
            <span className="claimall__note muted">
              Gas ≈ {gasUsd === null ? "n/a" : formatUsd(claimGasUsd(1, ethUsd))} per claim; coins under{" "}
              {formatUsd(DUST_USD)} start unticked.
            </span>
          </div>
          <div className="convert__total">
            {targets.length > 0 && (
              <span className="convert__total-text">
                <span className="mono">{formatUsd(totalUsd)}</span>
                {gasUsd !== null && <span className="muted"> minus ≈ {formatUsd(gasUsd)} gas</span>}
              </span>
            )}
            <button
              className="btn btn--primary"
              onClick={() => void run(targets)}
              disabled={running || targets.length === 0}
              title={targets.length === 0 ? "Tick the coins to claim" : "Send one claim per ticked coin"}
            >
              {running ? <span className="spinner spinner--light" aria-hidden="true" /> : null}
              {running
                ? "Claiming…"
                : targets.length > 1
                  ? `Claim ${targets.length} coins`
                  : targets.length === 1
                    ? "Claim 1 coin"
                    : "Claim"}
            </button>
          </div>
        </footer>
      </div>
    </Modal>
  );
}
