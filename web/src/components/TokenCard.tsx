import type { TokenView } from "../../../src/dashboard/types.js";
import { useClaim } from "../hooks/useClaim.js";
import { formatPct, formatPrice, formatUnits, formatUsd, timeAgo } from "../lib/format.js";
import { ClaimButton } from "./ClaimButton.js";
import { AlertIcon } from "./Icons.js";
import { TokenImage } from "./TokenImage.js";
import { TokenLinks } from "./TokenLinks.js";

export interface TokenCardProps {
  token: TokenView;
  /** Called after a claim settles so the owner can refetch balances and fees. */
  onClaimed: () => void;
  /** Block explorer origin used for transaction links. */
  explorerBase: string;
}

function trend(value: number | null): "up" | "down" | "flat" {
  if (value === null || value === 0) return "flat";
  return value > 0 ? "up" : "down";
}

/**
 * One launched token: identity (logo, ticker, name, pair), market snapshot, creator-fee balances with the claim
 * action, wallet holdings, and outbound links. Self-contained; render it anywhere a `TokenView` is available.
 */
export function TokenCard({ token, onClaimed, explorerBase }: TokenCardProps) {
  const claim = useClaim(token.address, token.claim, onClaimed);
  const fees = token.fees;
  const hasUnclaimed = fees !== null && (fees.unclaimed0 !== "0" || fees.unclaimed1 !== "0");
  const change = token.market?.priceChange24h ?? null;
  const dir = trend(change);
  const decimals = 18;
  // Fees pay out in the launched token plus the paired stock token; both amounts are shown under the USD value.
  const rawFees = (tokenAmount: string, pairAmount: string) =>
    `${formatUnits(tokenAmount, decimals, { compact: true })} ${token.ticker} + ${formatUnits(pairAmount, token.pair.decimals)} ${token.pair.symbol}`;
  const unclaimedRaw = fees ? rawFees(fees.unclaimedToken, fees.unclaimedNumeraire) : "";
  const claimedRaw = fees ? rawFees(fees.claimedToken, fees.claimedNumeraire) : "";

  return (
    <article className="card token-card" data-address={token.address}>
      <header className="token-card__head">
        <TokenImage src={token.imageUrl} ticker={token.ticker} name={token.name} />
        <div className="token-card__title">
          <div className="token-card__ticker-row">
            <h3 className="token-card__ticker">${token.ticker}</h3>
            <span className="badge badge--pair" title={`Paired with ${token.pair.name}`}>
              {token.pair.symbol}
            </span>
            {token.launch.origin === "chain" && (
              <span
                className="badge"
                title="Launched from this wallet outside the bot (j7tracker, the long.xyz app, ...); found on chain"
              >
                manual
              </span>
            )}
          </div>
          <p className="token-card__name" title={token.name}>
            {token.name}
          </p>
          <p className="token-card__meta">
            {token.launch.handle && `@${token.launch.handle} · `}
            {timeAgo(token.launch.startedAt)}
            {token.market?.status && (
              <>
                {" · "}
                <span
                  className={`token-card__status token-card__status--${token.market.status}`}
                  title="long.xyz pool status"
                >
                  {token.market.status}
                </span>
              </>
            )}
          </p>
        </div>
        <div className="token-card__price">
          <span className="token-card__price-value">{formatPrice(token.market?.priceUsd)}</span>
          <span className={`token-card__change token-card__change--${dir}`}>{formatPct(change)}</span>
        </div>
      </header>

      <dl className="stats-row">
        <div>
          <dt>Market cap</dt>
          <dd>{formatUsd(token.market?.marketCapUsd, { compact: true })}</dd>
        </div>
        <div>
          <dt>24h volume</dt>
          <dd>{formatUsd(token.market?.volume24hUsd, { compact: true })}</dd>
        </div>
        <div>
          <dt>Holding</dt>
          <dd title={`${formatUnits(token.holdings.tokenBalance, decimals)} ${token.ticker}`}>
            {formatUsd(token.holdings.tokenUsd, { compact: true })}
          </dd>
        </div>
        <div>
          <dt>Launch gas</dt>
          <dd>{token.launch.gasWei ? `${formatUnits(token.launch.gasWei, 18)} ETH` : "-"}</dd>
        </div>
      </dl>

      <section className="fees" aria-label="Creator fees">
        <div className="fees__cols">
          <div className="fees__col">
            <span className="fees__label">Claimable</span>
            <span className={`fees__value ${hasUnclaimed ? "fees__value--live" : ""}`}>
              {fees ? formatUsd(fees.unclaimedUsd) : "-"}
            </span>
            {fees && (
              <span className="fees__raw" title={`${unclaimedRaw} (paid out in the token plus the paired stock token)`}>
                {unclaimedRaw}
              </span>
            )}
          </div>
          <div className="fees__col">
            <span className="fees__label">Claimed</span>
            <span className="fees__value">{fees ? formatUsd(fees.claimedUsd) : "-"}</span>
            {fees && (
              <span className="fees__raw" title={claimedRaw}>
                {claimedRaw}
              </span>
            )}
          </div>
        </div>
        <ClaimButton
          state={claim}
          unclaimedUsd={fees?.unclaimedUsd ?? null}
          hasUnclaimed={hasUnclaimed && claim.phase !== "confirmed"}
          explorerBase={explorerBase}
        />
      </section>

      <footer className="token-card__foot">
        <TokenLinks
          links={token.links}
          tweet={token.tweet}
          image={token.launch.image}
          decisions={token.launch.decisions}
        />
        {token.errors.length > 0 && (
          <ul className="issues" aria-label="Data issues">
            {token.errors.map((e) => (
              <li key={e} className="chip chip--warn" title={e}>
                <AlertIcon /> {e.split(":")[0]}
              </li>
            ))}
          </ul>
        )}
      </footer>
    </article>
  );
}
