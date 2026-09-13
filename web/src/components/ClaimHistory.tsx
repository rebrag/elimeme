import type { ClaimRecord, TokenView } from "../../../src/dashboard/types.js";
import { formatDate, formatUnits, shortAddress } from "../lib/format.js";

interface Props {
  claims: ClaimRecord[];
  tokens: TokenView[];
  explorerBase: string;
}

/** The predicted payout, labelled with the launched token and its pair rather than pool currency order. */
function payout(c: ClaimRecord, token: TokenView | undefined): string {
  const tokenIsCurrency0 = c.currency0.toLowerCase() === c.tokenAddress.toLowerCase();
  const tokenAmount = tokenIsCurrency0 ? c.expectedFees0 : c.expectedFees1;
  const pairAmount = tokenIsCurrency0 ? c.expectedFees1 : c.expectedFees0;
  const ticker = token?.ticker ?? shortAddress(c.tokenAddress);
  const pair = token?.pair.symbol ?? "pair";
  const pairDecimals = token?.pair.decimals ?? 18;
  return `${formatUnits(tokenAmount, 18, { compact: true })} ${ticker} + ${formatUnits(pairAmount, pairDecimals)} ${pair}`;
}

/** Every claim the dashboard has sent, newest first. */
export function ClaimHistory({ claims, tokens, explorerBase }: Props) {
  if (claims.length === 0) return null;
  const tokenFor = (address: string) => tokens.find((t) => t.address.toLowerCase() === address.toLowerCase());
  return (
    <section className="card history" aria-label="Claim history">
      <h2 className="history__title">Claims</h2>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>When</th>
              <th>Token</th>
              <th>Status</th>
              <th>Payout</th>
              <th>Gas</th>
              <th>Tx</th>
            </tr>
          </thead>
          <tbody>
            {claims.map((c) => {
              const token = tokenFor(c.tokenAddress);
              return (
                <tr key={c.id}>
                  <td>{formatDate(c.startedAt)}</td>
                  <td className="mono">${token?.ticker ?? shortAddress(c.tokenAddress)}</td>
                  <td>
                    <span className={`badge badge--claim badge--${c.status}`}>{c.status}</span>
                    {c.error && <span className="history__error"> {c.error}</span>}
                  </td>
                  <td className="mono">{payout(c, token)}</td>
                  <td className="mono">{c.gasWei ? `${formatUnits(c.gasWei, 18)} ETH` : "-"}</td>
                  <td>
                    {c.txHash ? (
                      <a
                        href={`${explorerBase}/tx/${c.txHash}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mono"
                      >
                        {shortAddress(c.txHash)}
                      </a>
                    ) : (
                      "-"
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
