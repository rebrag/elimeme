import { formatCost, refusalCost } from "../../../src/config/pricing.js";
import type { RefusedIdeaView, TokenView, VerdictView } from "../../../src/dashboard/types.js";
import { useClaim } from "../hooks/useClaim.js";
import { formatCount, formatDuration, formatPct, formatPrice, formatUnits, formatUsd, timeAgo } from "../lib/format.js";
import { ClaimButton } from "./ClaimButton.js";
import { AlertIcon } from "./Icons.js";
import { TokenImage } from "./TokenImage.js";
import { TokenLinks } from "./TokenLinks.js";

export interface TokenCardProps {
  /** A launched token, or an idea the judge refused; the card keeps the same shape for both. */
  token: TokenView | RefusedIdeaView;
  /** Called after a claim settles so the owner can refetch balances and fees. */
  onClaimed: () => void;
  /** Block explorer origin used for transaction links. */
  explorerBase: string;
}

function trend(value: number | null): "up" | "down" | "flat" {
  if (value === null || value === 0) return "flat";
  return value > 0 ? "up" : "down";
}

/** A refused idea has no address: no token was ever made for it. */
export function isRefused(token: TokenView | RefusedIdeaView): token is RefusedIdeaView {
  return !("address" in token);
}

/**
 * One launched token: identity (logo, ticker, name, pair), market snapshot, creator-fee balances with the claim
 * action, wallet holdings, and outbound links. Self-contained; render it anywhere a `TokenView` is available.
 * Given a `RefusedIdeaView` instead, the same card shows the idea, its score and the judge's reason.
 */
export function TokenCard({ token, onClaimed, explorerBase }: TokenCardProps) {
  return isRefused(token) ? (
    <RefusedCard idea={token} />
  ) : (
    <LaunchedCard token={token} onClaimed={onClaimed} explorerBase={explorerBase} />
  );
}

/** "9/10" with the judge's one-line reason on hover. */
function ScoreBadge({ verdict }: { verdict: VerdictView }) {
  const level = verdict.score >= verdict.threshold ? "pass" : verdict.score >= verdict.threshold - 2 ? "near" : "low";
  const title = verdict.hook ? `Hook: ${verdict.hook}. ${verdict.joke}` : verdict.joke;
  return (
    <span className={`badge badge--score badge--score-${level}`} title={title}>
      {verdict.score}/10
    </span>
  );
}

function LaunchedCard({ token, onClaimed, explorerBase }: { token: TokenView } & Omit<TokenCardProps, "token">) {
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
            {token.verdict && <ScoreBadge verdict={token.verdict} />}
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
        <TokenLinks links={token.links} tweet={token.tweet} />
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

/**
 * An idea the judge scored below the bar. Same head as a launched token, then the judge's reason, the alternates
 * and what the call cost, in place of market and fee figures. On a reuse rule the logo is the one the launch would
 * have copied from gmgn.ai (a search names it, so it costs nothing); a rule that draws its own has only the prompt.
 */
function RefusedCard({ idea }: { idea: RefusedIdeaView }) {
  const { verdict, reuse } = idea;
  const cost = refusalCost(idea.model);
  return (
    <article className="card token-card token-card--refused" data-refused={idea.id}>
      <header className="token-card__head">
        <TokenImage src={reuse?.imageUrl ?? null} ticker={idea.ticker} name={idea.name} />
        <div className="token-card__title">
          <div className="token-card__ticker-row">
            <h3 className="token-card__ticker">${idea.ticker}</h3>
            <span className="badge badge--pair" title={`Paired with ${idea.pair.name}`}>
              {idea.pair.symbol}
            </span>
          </div>
          <p className="token-card__name" title={idea.name}>
            {idea.name}
          </p>
          <p className="token-card__meta" title={`rule ${idea.launch.rule}`}>
            @{idea.launch.handle} · {timeAgo(idea.launch.startedAt)}
            {idea.launch.dryRun ? " · dry run" : ""}
          </p>
        </div>
        <div className="token-card__price" title={`Scored ${verdict.score} of 10; a launch needs ${verdict.threshold}`}>
          <span className="token-card__score">
            {verdict.score}
            <span className="token-card__score-of">/10</span>
          </span>
          <span className="token-card__change token-card__change--down">needs {verdict.threshold}</span>
        </div>
      </header>

      <p className="token-card__joke">
        {verdict.hook !== null && (
          <span
            className={`token-card__hook ${verdict.hook === "none" ? "token-card__hook--none" : ""}`}
            title="Gate 1: what in the post itself justified launching now"
          >
            {verdict.hook === "none" ? "routine post" : verdict.hook}
          </span>
        )}
        {verdict.joke}
      </p>

      <dl className="stats-row stats-row--refused">
        <div className="stats-row__wide">
          <dt>Alternates</dt>
          <dd title={idea.alternates.join(", ")}>
            {idea.alternates.length > 0 ? idea.alternates.map((a) => `$${a}`).join(" ") : "-"}
          </dd>
        </div>
        <div>
          <dt>Credits</dt>
          <dd title={`One ${idea.model} naming call, spent before the refusal; nothing else was made`}>
            {cost === null ? "n/a" : `≈ ${formatCost(cost)}`}
          </dd>
        </div>
        <div>
          <dt>Judged in</dt>
          <dd>{formatDuration(idea.launch.elapsedMs)}</dd>
        </div>
      </dl>

      {reuse === undefined ? (
        <p className="token-card__prompt" title={idea.imagePrompt}>
          <span className="token-card__prompt-k">Logo it would draw</span> {idea.imagePrompt}
        </p>
      ) : reuse === null ? (
        <p
          className="token-card__prompt"
          title="The reuse rule searched gmgn.ai for a proven coin with this name and found none"
        >
          <span className="token-card__prompt-k">Logo it would copy</span> none on gmgn.ai
        </p>
      ) : (
        <p
          className="token-card__prompt"
          title={
            reuse.tier === "name"
              ? `${reuse.name} ($${reuse.symbol}) on ${reuse.chain}: the same-named coin that already sold`
              : `${reuse.name} ($${reuse.symbol}) on ${reuse.chain}: a coin sharing the ticker's word, no same-named one qualified`
          }
        >
          <span className="token-card__prompt-k">Logo it would copy</span>
          <span className="token-card__reuse-coin">
            ${reuse.symbol} {reuse.name}
          </span>
          {" · "}
          {reuse.chain} · ATH {formatUsd(reuse.athMarketCap, { compact: true })} · {formatCount(reuse.holders)} holders
        </p>
      )}

      <footer className="token-card__foot">
        <TokenLinks links={idea.links} tweet={idea.tweet} />
      </footer>
    </article>
  );
}
