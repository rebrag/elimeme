import type { SwapRecord } from "../../../src/dashboard/types.js";
import { formatDate, formatEth, formatUnits, shortAddress } from "../lib/format.js";

interface Props {
  swaps: SwapRecord[];
  explorerBase: string;
}

const STEP_COPY: Record<SwapRecord["step"], string> = {
  queued: "queued",
  quoting: "quoting",
  approving: "approving",
  swapping: "swapping",
  done: "done",
};

/** What the sale paid: the measured ETH when known, else the quote, marked as such. */
function received(s: SwapRecord): string {
  if (s.receivedWei) return formatEth(s.receivedWei, { fine: true });
  if (s.expectedOutWei) return `≈ ${formatEth(s.expectedOutWei, { fine: true })}`;
  return "-";
}

/** Every sale for ETH the dashboard has sent, newest first. */
export function SwapHistory({ swaps, explorerBase }: Props) {
  if (swaps.length === 0) return null;
  return (
    <section className="card history" aria-label="Swap history">
      <h2 className="history__title">Conversions to ETH</h2>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>When</th>
              <th>Sold</th>
              <th>Status</th>
              <th>ETH received</th>
              <th>Route</th>
              <th>Slippage</th>
              <th>Gas</th>
              <th>Tx</th>
            </tr>
          </thead>
          <tbody>
            {swaps.map((s) => (
              <tr key={s.id}>
                <td>{formatDate(s.startedAt)}</td>
                <td className="mono">
                  {formatUnits(s.amountIn, s.decimals, { compact: true })} {s.symbol}
                </td>
                <td>
                  <span className={`badge badge--claim badge--${s.status}`}>
                    {s.status === "pending" ? STEP_COPY[s.step] : s.status}
                  </span>
                  {s.error && <span className="history__error"> {s.error}</span>}
                </td>
                <td className="mono">{s.status === "failed" ? "-" : received(s)}</td>
                <td>{s.provider ?? "-"}</td>
                <td className="mono">{s.slippageBps / 100}%</td>
                <td className="mono">{s.gasWei ? formatEth(s.gasWei, { fine: true }) : "-"}</td>
                <td>
                  {s.txHash ? (
                    <a
                      href={`${explorerBase}/tx/${s.txHash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mono"
                    >
                      {shortAddress(s.txHash)}
                    </a>
                  ) : s.approveTxHash ? (
                    <a
                      href={`${explorerBase}/tx/${s.approveTxHash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mono"
                      title="Approval transaction; the swap follows"
                    >
                      {shortAddress(s.approveTxHash)}
                    </a>
                  ) : (
                    "-"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
