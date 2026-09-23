import type { Summary } from "../../../src/dashboard/types.js";
import { formatDate, formatEth, formatUnits, formatUsd } from "../lib/format.js";
import { formatCredits } from "../lib/spend.js";
import { Stat } from "./Stat.js";

function tone(value: number | null): "up" | "down" | "neutral" {
  if (value === null || value === 0) return "neutral";
  return value > 0 ? "up" : "down";
}

/** The wallet in seven tiles: net P&L first, then what makes it up. */
export function SummaryStats({ summary }: { summary: Summary }) {
  const holdingsSub =
    summary.numeraires.length > 0
      ? summary.numeraires.map((n) => `${formatUnits(n.balance, n.decimals)} ${n.symbol}`).join(" · ")
      : "no stock tokens held";
  const gasWei = BigInt(summary.gasWeiLaunches) + BigInt(summary.gasWeiClaims) + BigInt(summary.gasWeiSwaps);
  const costsUsd = summary.gasUsd === null ? null : summary.gasUsd + summary.apiUsd;
  const costsTitle =
    `Gas: ${formatEth(gasWei.toString())} over ${summary.tokenCount} launches, claims and sales. ` +
    `API credits (Claude, image model): ${formatCredits(summary.apiUsd)}` +
    (summary.apiSince
      ? `, counted since ${formatDate(summary.apiSince)}; earlier spend is not on record.`
      : ", none on record yet.");

  return (
    <div className="summary__grid">
      <Stat
        hero
        label="Net P&L"
        value={formatUsd(summary.netUsd, { signed: true })}
        tone={tone(summary.netUsd)}
        sub={
          summary.netUsd === null
            ? "needs an ETH price and token prices"
            : summary.soldWei !== "0"
              ? "claimable + holdings + sold - costs"
              : "claimable + holdings - costs"
        }
      />
      <Stat
        label="Claimable fees"
        value={formatUsd(summary.unclaimedUsd)}
        tone={summary.unclaimedUsd > 0 ? "accent" : "neutral"}
        sub="waiting in the pools"
      />
      <Stat label="Claimed fees" value={formatUsd(summary.claimedUsd)} sub="already collected" />
      <Stat label="Holdings" value={formatUsd(summary.holdingsUsd)} sub={holdingsSub} title={holdingsSub} />
      <Stat
        label="Costs"
        value={formatUsd(costsUsd)}
        tone={costsUsd ? "down" : "neutral"}
        sub={`gas ${formatUsd(summary.gasUsd)} · API ${formatCredits(summary.apiUsd)}`}
        title={costsTitle}
      />
      <Stat
        label="ETH balance"
        value={formatEth(summary.ethBalanceWei)}
        sub={
          summary.ethBalanceUsd !== null
            ? `${formatUsd(summary.ethBalanceUsd)} at ${formatUsd(summary.ethUsd)}/ETH`
            : "ETH price unavailable"
        }
      />
      <Stat
        label="Launches"
        value={String(summary.tokenCount)}
        sub={
          summary.failedLaunches > 0
            ? `${summary.failedLaunches} failed · ${Math.round((100 * summary.tokenCount) / (summary.tokenCount + summary.failedLaunches))}% success`
            : "no failures"
        }
      />
    </div>
  );
}
