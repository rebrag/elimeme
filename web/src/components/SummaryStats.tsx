import type { Summary } from "../../../src/dashboard/types.js";
import { formatEth, formatUnits, formatUsd } from "../lib/format.js";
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
              ? "claimable + holdings + sold - gas"
              : "claimable + holdings - gas"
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
        label="Gas spent"
        value={formatUsd(summary.gasUsd)}
        tone={summary.gasUsd ? "down" : "neutral"}
        sub={`${formatEth((BigInt(summary.gasWeiLaunches) + BigInt(summary.gasWeiClaims) + BigInt(summary.gasWeiSwaps)).toString())} · ${summary.tokenCount} launches`}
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
