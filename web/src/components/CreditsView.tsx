import { useState } from "react";
import { PRICING_AS_OF } from "../../../src/config/pricing.js";
import type { SpendCallView, SpendRange, SpendTokens, SpendView } from "../../../src/dashboard/types.js";
import { useSpend } from "../hooks/useSpend.js";
import { formatDate, timeAgo } from "../lib/format.js";
import { formatCredits, formatTokens, OUTCOMES, PURPOSES, RANGES, shortError } from "../lib/spend.js";
import { ErrorBanner } from "./ErrorBanner.js";
import { Panel } from "./Panel.js";
import { SpendChart } from "./SpendChart.js";
import { Stat } from "./Stat.js";

const RANGE_KEY = "elimeme.dashboard.creditsRange";

function loadRange(): SpendRange {
  try {
    const raw = localStorage.getItem(RANGE_KEY);
    if (RANGES.some((r) => r.value === raw)) return raw as SpendRange;
  } catch {
    /* storage unavailable; fall through to the default */
  }
  return "7d";
}

function saveRange(range: SpendRange): void {
  try {
    localStorage.setItem(RANGE_KEY, range);
  } catch {
    /* best effort */
  }
}

function pct(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((100 * part) / whole)}%` : "-";
}

function tokenText(t: SpendTokens | null): string {
  if (!t) return "-";
  const parts = [`${formatTokens(t.input)} in`];
  if (t.cacheRead > 0) parts.push(`${formatTokens(t.cacheRead)} cached`);
  if (t.cacheWrite > 0) parts.push(`${formatTokens(t.cacheWrite)} cache write`);
  parts.push(`${formatTokens(t.output)} out`);
  return parts.join(" · ");
}

/** The tweet a call was made for, linked when it is a real one (dry-launch uses synthetic ids). */
function Account({ call }: { call: SpendCallView }) {
  if (!call.tag) return <span className="muted">{call.source}</span>;
  const { handle, tweetId } = call.tag;
  if (!/^\d+$/.test(tweetId)) return <span>@{handle}</span>;
  return (
    <a href={`https://x.com/${handle}/status/${tweetId}`} target="_blank" rel="noopener noreferrer">
      @{handle}
    </a>
  );
}

function Tiles({ view, rangeLabel }: { view: SpendView; rangeLabel: string }) {
  const liveSub =
    view.liveLaunches > 0 ? `all credits ÷ ${view.liveLaunches} live launches` : "no live launch in this range";
  return (
    <>
      <div className="credits__tiles">
        <Stat label="Today" value={formatCredits(view.totals.today)} sub="since midnight" />
        <Stat label="Last 7 days" value={formatCredits(view.totals.last7d)} />
        <Stat label="Last 30 days" value={formatCredits(view.totals.last30d)} />
        <Stat
          label="On record"
          value={formatCredits(view.totals.all)}
          sub={view.since ? `since ${formatDate(view.since)}` : "nothing yet"}
        />
      </div>
      <h3 className="credits__heading">In {rangeLabel}</h3>
      <div className="credits__tiles">
        <Stat label="Spent" value={formatCredits(view.usd)} sub={`${view.calls} paid calls`} />
        <Stat label="Per live coin" value={formatCredits(view.perLiveLaunch)} sub={liveSub} title={liveSub} />
        <Stat
          label="Not launched"
          value={formatCredits(view.wastedUsd)}
          tone={view.wastedUsd > 0 ? "down" : "neutral"}
          sub={`${pct(view.wastedUsd, view.usd)} · skipped, failed, dry runs`}
          title="Credits spent on tweets that matched a rule but did not become a live coin: the meme check said no, a reuse search missed, the launch failed, or the bot was in dry-run mode."
        />
        <Stat
          label="Failed calls"
          value={String(view.failedCalls)}
          tone={view.failedCalls > 0 ? "down" : "neutral"}
          sub={view.failedCalls > 0 ? "cost unknown, not counted" : "none"}
          title="A call that errored or timed out returns no usage, so its cost is unknown and left out of every total. OpenAI can still finish and bill a picture the bot stopped waiting for."
        />
      </div>
    </>
  );
}

function ByPurpose({ view }: { view: SpendView }) {
  return (
    <section className="card history" aria-label="Credits by purpose">
      <h2 className="history__title">What they paid for</h2>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Call</th>
              <th>Provider</th>
              <th className="num">Calls</th>
              <th>Tokens</th>
              <th className="num">Cost</th>
              <th className="num">Share</th>
            </tr>
          </thead>
          <tbody>
            {view.byPurpose.map((p) => (
              <tr key={p.purpose}>
                <td title={PURPOSES[p.purpose].hint}>{PURPOSES[p.purpose].label}</td>
                <td className="muted">{p.provider === "anthropic" ? "Claude" : "OpenAI"}</td>
                <td className="num mono">
                  {p.calls}
                  {p.failed > 0 && <span className="history__error"> ({p.failed} failed)</span>}
                </td>
                <td className="mono muted">{tokenText(p.tokens)}</td>
                <td className="num mono">{formatCredits(p.usd)}</td>
                <td className="num">
                  <span className="credits__share">
                    <span className="credits__sharebar" style={{ width: pct(p.usd, view.usd) }} />
                    <span className="mono">{pct(p.usd, view.usd)}</span>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ByAccount({ view }: { view: SpendView }) {
  return (
    <section className="card history" aria-label="Credits by account">
      <h2 className="history__title">By account</h2>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Account</th>
              <th>Rule</th>
              <th className="num">Tweets</th>
              <th className="num">Launched</th>
              <th className="num">Skipped</th>
              <th className="num">Failed</th>
              <th className="num">Dry runs</th>
              <th className="num">Cost</th>
              <th className="num">Not launched</th>
            </tr>
          </thead>
          <tbody>
            {view.byAccount.map((a) => (
              <tr key={`${a.handle ?? ""}:${a.ruleId ?? a.source}`}>
                <td>
                  {a.handle ? (
                    <a href={`https://x.com/${a.handle}`} target="_blank" rel="noopener noreferrer">
                      @{a.handle}
                    </a>
                  ) : (
                    <span className="muted" title="Calls made outside a launch, e.g. by a script">
                      {a.source} (no tweet)
                    </span>
                  )}
                </td>
                <td className="mono muted">{a.ruleId ?? "-"}</td>
                <td className="num mono">{a.handle ? a.tweets : "-"}</td>
                <td className="num mono">{a.handle ? a.launched : "-"}</td>
                <td className="num mono">{a.handle ? a.skipped : "-"}</td>
                <td className="num mono">{a.handle ? a.failed : "-"}</td>
                <td className="num mono">{a.handle ? a.dryRuns : "-"}</td>
                <td className="num mono">{formatCredits(a.usd)}</td>
                <td className="num mono">{a.handle ? formatCredits(a.wastedUsd) : "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Recent({ view }: { view: SpendView }) {
  return (
    <section className="card history" aria-label="Recent paid calls">
      <h2 className="history__title">
        Recent calls
        {view.calls > view.recent.length && (
          <span className="muted credits__note">
            {" "}
            the newest {view.recent.length} of {view.calls}
          </span>
        )}
      </h2>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>When</th>
              <th>Call</th>
              <th>Account</th>
              <th>Model</th>
              <th>Tokens</th>
              <th className="num">Took</th>
              <th className="num">Cost</th>
              <th>Tweet</th>
            </tr>
          </thead>
          <tbody>
            {view.recent.map((c, i) => {
              const outcome = OUTCOMES[c.outcome];
              const dry = c.tag?.dryRun;
              return (
                <tr key={`${c.at}:${i}`}>
                  <td title={formatDate(c.at)}>{timeAgo(c.at)}</td>
                  <td title={PURPOSES[c.purpose].hint}>{PURPOSES[c.purpose].label}</td>
                  <td>
                    <Account call={c} />
                  </td>
                  <td className="mono muted">{c.model}</td>
                  <td className="mono muted">
                    {c.ok ? (
                      tokenText(c.tokens)
                    ) : (
                      <span className="history__error credits__err" title={c.error ?? undefined}>
                        {shortError(c.error)}
                      </span>
                    )}
                  </td>
                  <td className="num mono muted">{(c.ms / 1000).toFixed(1)}s</td>
                  <td className="num mono" title={c.basis === "per-image" ? "list price per picture" : undefined}>
                    {c.ok ? formatCredits(c.usd) : "unknown"}
                  </td>
                  <td>
                    <span className={`badge ${outcome.badge}`} title={c.outcomeDetail ?? undefined}>
                      {outcome.label}
                      {dry && c.outcome !== "none" ? " (dry)" : ""}
                    </span>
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

/** Where the bot's API credits go: totals, a 30-day chart, and the calls behind them by purpose and account. */
export function CreditsView() {
  const [range, setRange] = useState<SpendRange>(loadRange);
  const { view, loading, error } = useSpend(range);
  const rangeLabel = RANGES.find((r) => r.value === range)?.long ?? range;

  const pick = (next: SpendRange) => {
    setRange(next);
    saveRange(next);
  };

  const actions = (
    <div className="segmented" role="radiogroup" aria-label="Range">
      {RANGES.map((r) => (
        <label key={r.value} className={`segmented__option ${range === r.value ? "segmented__option--on" : ""}`}>
          <input
            type="radio"
            name="credits-range"
            value={r.value}
            checked={range === r.value}
            onChange={() => pick(r.value)}
          />
          {r.label}
        </label>
      ))}
    </div>
  );

  return (
    <Panel
      title="Credits"
      hint={`Claude and image-model spend at list prices as of ${PRICING_AS_OF}`}
      actions={actions}
    >
      <div className={`credits${loading && view ? " credits--loading" : ""}`}>
        {error && <ErrorBanner message={error} stale={view !== null} />}
        {!view ? (
          <p className="muted">Loading…</p>
        ) : view.since === null ? (
          <div className="empty">
            <h2>No paid calls on record yet</h2>
            <p>
              Every Claude and image-model call the bot and its scripts make is booked here from now on, with the tweet
              it was for and how that launch ended. Nothing before that is known; the Claude Console&apos;s Usage page
              has the full history.
            </p>
          </div>
        ) : (
          <>
            <Tiles view={view} rangeLabel={rangeLabel} />
            <section className="card history" aria-label="Daily credits, last 30 days">
              <h2 className="history__title">Daily, last 30 days</h2>
              <SpendChart days={view.daily} />
            </section>
            {view.calls === 0 ? (
              <p className="muted credits__none">No paid calls in {rangeLabel}.</p>
            ) : (
              <>
                <ByPurpose view={view} />
                <ByAccount view={view} />
                <Recent view={view} />
              </>
            )}
            <p className="credits__foot muted">
              Costs are measured token counts times list prices, booked as each call returns; Anthropic&apos;s own
              invoice is the final word (Claude Console, Usage and Cost).
              {view.unpricedCalls > 0 &&
                ` ${view.unpricedCalls} calls used a model with no price on file and count as $0.`}
              {view.malformed > 0 && ` ${view.malformed} unreadable ledger lines were skipped.`} Ledger:{" "}
              <span className="mono">{view.file}</span>
            </p>
          </>
        )}
      </div>
    </Panel>
  );
}
