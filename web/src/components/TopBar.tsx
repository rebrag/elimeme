import { useState } from "react";
import type { Summary } from "../../../src/dashboard/types.js";
import { useNow } from "../hooks/useNow.js";
import { shortAddress, timeAgo } from "../lib/format.js";
import { formatUsd } from "../lib/format.js";
import { CheckIcon, CoinsIcon, CopyIcon, ExternalIcon, GearIcon, InfoIcon, RefreshIcon, SwapIcon } from "./Icons.js";

interface Props {
  /** Null until the first portfolio load; the bar then shows the brand alone. */
  summary: Summary | null;
  updatedAt: number | null;
  refreshing: boolean;
  onRefresh: () => void;
  /** Opens the panel that claims the creator fees of every coin. */
  onClaimAll: () => void;
  /** Whether any pool holds fees for the wallet. */
  claimable: boolean;
  /** A claim is confirming right now. */
  claiming: boolean;
  /** Opens the panel that sells held tokens for ETH. */
  onConvert: () => void;
  /** Whether the wallet holds anything a conversion could sell (or one is already running). */
  convertible: boolean;
  /** A sale is in flight right now. */
  converting: boolean;
  explorerBase: string;
  onOpenSettings: () => void;
  onOpenHelp: () => void;
}

/** The bar across the top: who this is, when it last loaded, and the actions that are not about one panel. */
export function TopBar({
  summary,
  updatedAt,
  refreshing,
  onRefresh,
  onClaimAll,
  claimable,
  claiming,
  onConvert,
  convertible,
  converting,
  explorerBase,
  onOpenSettings,
  onOpenHelp,
}: Props) {
  const claimableUsd = summary?.unclaimedUsd ?? 0;
  const [copied, setCopied] = useState(false);
  const now = useNow();
  const holdUntil = summary?.pacing.holdUntil ? Date.parse(summary.pacing.holdUntil) : null;
  const holdSeconds = holdUntil !== null && holdUntil > now ? Math.ceil((holdUntil - now) / 1000) : null;

  const copy = async () => {
    if (!summary) return;
    try {
      await navigator.clipboard.writeText(summary.wallet);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked; the address is still visible */
    }
  };

  return (
    <header className="topbar">
      <div className="topbar__left">
        <h1 className="topbar__brand">elimeme</h1>
        {summary && (
          <span className="topbar__wallet">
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
            <span className="topbar__chain">Robinhood Chain</span>
          </span>
        )}
      </div>
      <div className="topbar__right">
        <span
          className="topbar__updated"
          aria-live="polite"
          title={
            summary?.refreshing
              ? "long.xyz figures for these tokens are being fetched; the cards fill in as they arrive"
              : undefined
          }
        >
          {refreshing
            ? "refreshing…"
            : summary?.refreshing
              ? `fetching ${summary.refreshing} token${summary.refreshing === 1 ? "" : "s"}…`
              : updatedAt
                ? `updated ${timeAgo(new Date(updatedAt).toISOString(), now)}`
                : ""}
        </span>
        {holdSeconds !== null && (
          <span
            className="chip chip--warn topbar__hold"
            title={`long.xyz answered with a Cloudflare rate-limit challenge (${summary?.pacing.challenges ?? 0} since the dashboard started). Every long.xyz call from this machine is paused until it lifts; the figures on screen are the last ones fetched.`}
          >
            long.xyz rate limited · {holdSeconds}s
          </span>
        )}
        <button
          className="btn btn--ghost btn--sm"
          onClick={onRefresh}
          disabled={refreshing}
          title="Fetch fresh data now"
        >
          <RefreshIcon className={refreshing ? "spin" : ""} />
          <span className="topbar__label">Refresh</span>
        </button>
        <button
          className="btn btn--primary btn--sm"
          onClick={onClaimAll}
          disabled={!claimable && !claiming}
          aria-haspopup="dialog"
          title={
            claimable
              ? "Claim the creator fees waiting in every coin's pool, one transaction per coin"
              : "Nothing to claim: no pool holds fees for this wallet right now"
          }
        >
          {claiming ? <span className="spinner spinner--light" aria-hidden="true" /> : <CoinsIcon />}
          <span className="topbar__label">
            {claiming ? "Claiming…" : claimableUsd > 0 ? `Claim ${formatUsd(claimableUsd)}` : "Claim fees"}
          </span>
        </button>
        <button
          className="btn btn--primary btn--sm"
          onClick={onConvert}
          disabled={!convertible}
          title={
            convertible
              ? "Sell the tokens and stock tokens the wallet holds for ETH, which pays for launches"
              : "Nothing to convert: the wallet holds no tokens from its launches"
          }
        >
          {converting ? <span className="spinner" aria-hidden="true" /> : <SwapIcon />}
          <span className="topbar__label">{converting ? "Converting…" : "Convert to ETH"}</span>
        </button>
        <span className="topbar__divider" aria-hidden="true" />
        <button
          className="icon-btn"
          onClick={onOpenHelp}
          aria-haspopup="dialog"
          title="How a coin is made"
          aria-label="How a coin is made"
        >
          <InfoIcon />
        </button>
        <button
          className="icon-btn"
          onClick={onOpenSettings}
          aria-haspopup="dialog"
          title="Settings"
          aria-label="Settings"
        >
          <GearIcon />
        </button>
      </div>
    </header>
  );
}
