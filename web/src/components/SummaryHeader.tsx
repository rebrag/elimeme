import { useEffect, useState } from "react";
import type { Summary } from "../../../src/dashboard/types.js";
import { formatEth, formatUnits, formatUsd, shortAddress, timeAgo } from "../lib/format.js";
import { CheckIcon, CopyIcon, ExternalIcon, RefreshIcon, SwapIcon } from "./Icons.js";
import { Stat } from "./Stat.js";

interface Props {
  summary: Summary;
  updatedAt: number | null;
  refreshing: boolean;
  onRefresh: () => void;
  /** Opens the panel that sells held tokens for ETH. */
  onConvert: () => void;
  /** Whether the wallet holds anything a conversion could sell (or one is already running). */
  convertible: boolean;
  /** A sale is in flight right now. */
  converting: boolean;
  explorerBase: string;
}

function tone(value: number | null): "up" | "down" | "neutral" {
  if (value === null || value === 0) return "neutral";
  return value > 0 ? "up" : "down";
}

export function SummaryHeader({
  summary,
  updatedAt,
  refreshing,
  onRefresh,
  onConvert,
  convertible,
  converting,
  explorerBase,
}: Props) {
  const [copied, setCopied] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(summary.wallet);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked; the address is still visible */
    }
  };

  const holdingsSub =
    summary.numeraires.length > 0
      ? summary.numeraires.map((n) => `${formatUnits(n.balance, n.decimals)} ${n.symbol}`).join(" · ")
      : "no stock tokens held";

  return (
    <header className="summary">
      <div className="summary__top">
        <div>
          <h1 className="summary__title">elimeme</h1>
          <p className="summary__wallet">
            <span className="mono" title={summary.wallet}>
              {shortAddress(summary.wallet)}
            </span>
            <button
              className="icon-btn"
              onClick={() => void copy()}
              title="Copy wallet address"
              aria-label="Copy wallet address"
            >
              {copied ? <CheckIcon /> : <CopyIcon />}
            </button>
            <a
              className="icon-btn"
              href={`${explorerBase}/address/${summary.wallet}`}
              target="_blank"
              rel="noopener noreferrer"
              title="Wallet on Blockscout"
              aria-label="Wallet on Blockscout"
            >
              <ExternalIcon />
            </a>
            <span className="summary__chain">Robinhood Chain</span>
          </p>
        </div>
        <div className="summary__actions">
          <span className="summary__updated" aria-live="polite">
            {refreshing ? "refreshing…" : updatedAt ? `updated ${timeAgo(new Date(updatedAt).toISOString())}` : ""}
          </span>
          <button className="btn btn--ghost" onClick={onRefresh} disabled={refreshing} title="Fetch fresh data now">
            <RefreshIcon className={refreshing ? "spin" : ""} /> Refresh
          </button>
          <button
            className="btn btn--primary"
            onClick={onConvert}
            disabled={!convertible}
            title={
              convertible
                ? "Sell the tokens and stock tokens the wallet holds for ETH, which pays for launches"
                : "Nothing to convert: the wallet holds no tokens from its launches"
            }
          >
            {converting ? <span className="spinner" aria-hidden="true" /> : <SwapIcon />}
            {converting ? "Converting…" : "Convert to ETH"}
          </button>
        </div>
      </div>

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
    </header>
  );
}
