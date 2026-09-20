import { useState } from "react";
import type { Summary } from "../../../src/dashboard/types.js";
import { useNow } from "../hooks/useNow.js";
import { shortAddress, timeAgo } from "../lib/format.js";
import { CheckIcon, CopyIcon, ExternalIcon, GearIcon, InfoIcon, RefreshIcon, SwapIcon } from "./Icons.js";

interface Props {
  /** Null until the first portfolio load; the bar then shows the brand alone. */
  summary: Summary | null;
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
  onOpenSettings: () => void;
  onOpenHelp: () => void;
}

/** The bar across the top: who this is, when it last loaded, and the actions that are not about one panel. */
export function TopBar({
  summary,
  updatedAt,
  refreshing,
  onRefresh,
  onConvert,
  convertible,
  converting,
  explorerBase,
  onOpenSettings,
  onOpenHelp,
}: Props) {
  const [copied, setCopied] = useState(false);
  const now = useNow();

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
        <span className="topbar__updated" aria-live="polite">
          {refreshing ? "refreshing…" : updatedAt ? `updated ${timeAgo(new Date(updatedAt).toISOString(), now)}` : ""}
        </span>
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
