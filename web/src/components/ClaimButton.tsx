import type { ClaimState } from "../hooks/useClaim.js";
import { formatUsd } from "../lib/format.js";
import { CheckIcon } from "./Icons.js";

interface Props {
  state: ClaimState;
  unclaimedUsd: number | null;
  /** True when the fee record shows something to claim (USD may be unknown while raw amounts are not). */
  hasUnclaimed: boolean;
  explorerBase: string;
}

/** The claim call-to-action with its full lifecycle: idle, sending, confirming (with tx link), done, failed. */
export function ClaimButton({ state, unclaimedUsd, hasUnclaimed, explorerBase }: Props) {
  const { phase, claim, error } = state;
  const txLink = claim?.txHash ? `${explorerBase}/tx/${claim.txHash}` : null;

  if (phase === "submitting" || phase === "pending") {
    return (
      <div className="claim">
        <button className="btn btn--primary" disabled aria-busy="true">
          <span className="spinner" aria-hidden="true" />
          {phase === "submitting" ? "Sending…" : "Confirming…"}
        </button>
        {txLink && (
          <a className="claim__tx" href={txLink} target="_blank" rel="noopener noreferrer">
            view tx
          </a>
        )}
      </div>
    );
  }

  if (phase === "confirmed") {
    return (
      <div className="claim">
        <button className="btn btn--success" onClick={state.reset}>
          <CheckIcon /> Claimed
        </button>
        {txLink && (
          <a className="claim__tx" href={txLink} target="_blank" rel="noopener noreferrer">
            view tx
          </a>
        )}
      </div>
    );
  }

  return (
    <div className="claim">
      <button
        className="btn btn--primary"
        onClick={() => void state.start()}
        disabled={!hasUnclaimed}
        title={hasUnclaimed ? "Send the claim transaction from the hot wallet" : "Nothing to claim yet"}
      >
        {hasUnclaimed && unclaimedUsd !== null && unclaimedUsd > 0 ? `Claim ${formatUsd(unclaimedUsd)}` : "Claim fees"}
      </button>
      {phase === "failed" && error && (
        <span className="claim__error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
