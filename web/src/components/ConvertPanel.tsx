import { useCallback, useEffect, useMemo, useState } from "react";
import type { Portfolio, SwapQuoteView, SwapRecord } from "../../../src/dashboard/types.js";
import { api } from "../api/client.js";
import type { SwapsState } from "../hooks/useSwaps.js";
import { formatEth, formatUnits, formatUsd, weiToUsd } from "../lib/format.js";
import { CheckIcon, CloseIcon, RefreshIcon } from "./Icons.js";

interface Props {
  portfolio: Portfolio;
  swaps: SwapsState;
  /** When the panel was opened (ms since epoch); sales started after this are shown in their rows. */
  openedAt: number;
  explorerBase: string;
  onClose: () => void;
}

/** Returns the previous value while `key(value)` is unchanged, so effects keyed on it see content, not identity. */
function useStable<T>(value: T, key: (v: T) => string): T {
  const k = key(value);
  const [held, setHeld] = useState({ k, value });
  if (held.k !== k) {
    setHeld({ k, value });
    return value;
  }
  return held.value;
}

/** One thing the wallet can sell: a stock token it launched against, or a coin it launched. */
export interface Holding {
  address: string;
  symbol: string;
  decimals: number;
  kind: "numeraire" | "token";
  balance: string;
  usd: number | null;
}

/** Every non-zero balance the portfolio reports, stock tokens first, deduplicated by address. */
export function holdingsOf(portfolio: Portfolio): Holding[] {
  const out = new Map<string, Holding>();
  for (const n of portfolio.summary.numeraires) {
    if (n.balance === "0") continue;
    out.set(n.address.toLowerCase(), {
      address: n.address,
      symbol: n.symbol,
      decimals: n.decimals,
      kind: "numeraire",
      balance: n.balance,
      usd: n.usd,
    });
  }
  for (const t of portfolio.tokens) {
    const key = t.address.toLowerCase();
    if (t.holdings.tokenBalance === "0" || out.has(key)) continue;
    out.set(key, {
      address: t.address,
      symbol: t.ticker,
      decimals: 18,
      kind: "token",
      balance: t.holdings.tokenBalance,
      usd: t.holdings.tokenUsd,
    });
  }
  return [...out.values()];
}

type QuoteState = { status: "loading" } | { status: "ok"; quote: SwapQuoteView } | { status: "error"; error: string };

const STEP_COPY: Record<SwapRecord["step"], string> = {
  queued: "Queued",
  quoting: "Quoting…",
  approving: "Approving…",
  swapping: "Swapping…",
  done: "Done",
};

function holdingKey(h: Holding): string {
  return `${h.address.toLowerCase()}:${h.balance}`;
}

function sumWei(values: (string | null | undefined)[]): string {
  let total = 0n;
  for (const v of values) if (v) total += BigInt(v);
  return total.toString();
}

/**
 * Sells what the wallet holds for ETH. Every held asset is quoted when the panel opens; each row sells on its
 * own, or all of them go at once (the server sends them one after another). Rows stay after they sell so the
 * result is visible; a sold asset leaves the list on the next open.
 */
export function ConvertPanel({ portfolio, swaps, openedAt, explorerBase, onClose }: Props) {
  const ethUsd = portfolio.summary.ethUsd;
  const startSwap = swaps.sell;
  const [quotes, setQuotes] = useState<Map<string, QuoteState>>(new Map());
  const [sellError, setSellError] = useState<Map<string, string>>(new Map());

  // Holdings are re-derived on every portfolio poll; the same addresses and balances yield the same array, so
  // quoting keys off content rather than identity and a poll that changed nothing does not re-quote.
  const holdings = useStable(
    useMemo(() => holdingsOf(portfolio), [portfolio]),
    (h) => h.map(holdingKey).join(","),
  );

  /** The newest sale per asset that concerns this panel: still running, or started since it opened. */
  const tracked = useMemo(() => {
    const out = new Map<string, SwapRecord>();
    for (const s of swaps.swaps) {
      const key = s.tokenAddress.toLowerCase();
      const relevant = s.status === "pending" || Date.parse(s.startedAt) >= openedAt - 1000;
      if (!relevant) continue;
      const current = out.get(key);
      if (!current || s.startedAt > current.startedAt) out.set(key, s);
    }
    return out;
  }, [swaps.swaps, openedAt]);

  // A sold asset drops out of the portfolio; its row stays, built from the sale record, so the result is visible.
  const rows = useMemo(() => {
    const byAddress = new Map<string, Holding>();
    for (const h of holdings) byAddress.set(h.address.toLowerCase(), h);
    for (const [key, s] of tracked) {
      if (byAddress.has(key)) continue;
      byAddress.set(key, {
        address: s.tokenAddress,
        symbol: s.symbol,
        decimals: s.decimals,
        kind: s.kind,
        balance: s.amountIn,
        usd: null,
      });
    }
    return [...byAddress.values()];
  }, [holdings, tracked]);

  // Quote whatever is held and not already being sold, whenever that set changes: on open, when a claim lands,
  // and when a settled sale drops its asset from the portfolio. A quote is stored under the holding's key plus
  // the refresh generation, so a row with no entry is one still being quoted.
  const pendingByToken = swaps.pendingByToken;
  const idle = useStable(
    useMemo(() => holdings.filter((h) => !pendingByToken.has(h.address.toLowerCase())), [holdings, pendingByToken]),
    (h) => h.map(holdingKey).join(","),
  );
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (idle.length === 0) return;
    const ctrl = new AbortController();
    for (const h of idle) {
      const key = `${holdingKey(h)}:${generation}`;
      api
        .swapQuote({ token: h.address }, ctrl.signal)
        .then((quote) => setQuotes((prev) => new Map(prev).set(key, { status: "ok", quote })))
        .catch((err: unknown) => {
          if (ctrl.signal.aborted) return;
          const error = err instanceof Error ? err.message : String(err);
          setQuotes((prev) => new Map(prev).set(key, { status: "error", error }));
        });
    }
    return () => ctrl.abort();
  }, [idle, generation]);
  const quoteFor = (h: Holding): QuoteState => quotes.get(`${holdingKey(h)}:${generation}`) ?? { status: "loading" };
  const quoting = idle.some((h) => quoteFor(h).status === "loading");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);

  const sell = useCallback(
    async (h: Holding) => {
      setSellError((prev) => {
        const next = new Map(prev);
        next.delete(h.address.toLowerCase());
        return next;
      });
      try {
        await startSwap(h.address);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setSellError((prev) => new Map(prev).set(h.address.toLowerCase(), message));
      }
    },
    [startSwap],
  );

  const sellable = rows.filter((h) => {
    const key = h.address.toLowerCase();
    const t = tracked.get(key);
    return quoteFor(h).status === "ok" && !pendingByToken.has(key) && !(t && t.status === "confirmed");
  });
  const totalOutWei = sumWei(
    sellable.map((h) => {
      const q = quoteFor(h);
      return q.status === "ok" ? q.quote.amountOutWei : null;
    }),
  );
  const totalOutUsd = weiToUsd(totalOutWei, ethUsd);

  const sellAll = async () => {
    for (const h of sellable) await sell(h);
  };

  return (
    <div className="modal" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <section className="card modal__dialog convert" role="dialog" aria-modal="true" aria-labelledby="convert-title">
        <header className="convert__head">
          <div>
            <h2 id="convert-title" className="convert__title">
              Convert holdings to ETH
            </h2>
            <p className="convert__intro">
              Sells the coins and stock tokens the wallet holds from launches and claims. ETH pays for every launch, so
              this is what funds the next ones. Routed by long.xyz through Relay, Rialto or 0x at 1% slippage, widened
              in steps to at most 5% when a pool pays less than its quote.
            </p>
          </div>
          <button className="icon-btn" onClick={onClose} title="Close" aria-label="Close">
            <CloseIcon />
          </button>
        </header>

        {rows.length === 0 ? (
          <p className="convert__empty">Nothing to convert: the wallet holds no tokens from its launches.</p>
        ) : (
          <div className="table-wrap">
            <table className="table convert__table">
              <thead>
                <tr>
                  <th>Asset</th>
                  <th>Balance</th>
                  <th>Value</th>
                  <th>You get</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((h) => {
                  const key = h.address.toLowerCase();
                  const q = quoteFor(h);
                  const pending = pendingByToken.get(key);
                  const done = tracked.get(key);
                  const error = sellError.get(key);
                  const outUsd = q.status === "ok" ? weiToUsd(q.quote.amountOutWei, ethUsd) : null;
                  const txLink = (s: SwapRecord | undefined) =>
                    s?.txHash ? (
                      <a
                        className="claim__tx"
                        href={`${explorerBase}/tx/${s.txHash}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        view tx
                      </a>
                    ) : null;
                  return (
                    <tr key={key} data-address={h.address}>
                      <td>
                        <span className="convert__asset">
                          <span className="mono convert__symbol">{h.kind === "token" ? `$${h.symbol}` : h.symbol}</span>
                          <span className={`badge ${h.kind === "numeraire" ? "badge--pair" : ""}`}>
                            {h.kind === "numeraire" ? "stock token" : "launched coin"}
                          </span>
                        </span>
                      </td>
                      <td className="mono">{formatUnits(h.balance, h.decimals, { compact: true })}</td>
                      <td className="mono">{formatUsd(h.usd)}</td>
                      <td>
                        {pending ? (
                          <span className="convert__status">
                            <span className="spinner spinner--light" aria-hidden="true" /> {STEP_COPY[pending.step]}{" "}
                            {txLink(pending)}
                          </span>
                        ) : done?.status === "confirmed" ? (
                          <span className="convert__status convert__status--ok">
                            <CheckIcon /> Sold for {formatEth(done.receivedWei ?? done.expectedOutWei, { fine: true })}
                            {done.slippageBps > 100 ? ` at ${done.slippageBps / 100}% slippage` : ""} {txLink(done)}
                          </span>
                        ) : q.status === "ok" ? (
                          <span className="convert__quote">
                            <span className="mono">≈ {formatEth(q.quote.amountOutWei, { fine: true })}</span>
                            <span className="convert__quote-sub">
                              {outUsd !== null ? formatUsd(outUsd) : "USD unknown"} · via {q.quote.provider}
                              {q.quote.priceImpactPct !== null && q.quote.priceImpactPct >= 1
                                ? ` · ${q.quote.priceImpactPct.toFixed(1)}% impact`
                                : ""}
                              {q.quote.needsApproval ? " · 2 txs" : ""}
                            </span>
                          </span>
                        ) : q.status === "error" ? (
                          <span className="convert__status convert__status--error" title={q.error}>
                            {q.error}
                          </span>
                        ) : (
                          <span className="convert__status muted">
                            <span className="spinner spinner--light" aria-hidden="true" /> Quoting…
                          </span>
                        )}
                        {done?.status === "failed" && !pending && (
                          <span className="convert__status convert__status--error" role="alert">
                            {done.error ?? "Sale failed"} {txLink(done)}
                          </span>
                        )}
                        {error && (
                          <span className="convert__status convert__status--error" role="alert">
                            {error}
                          </span>
                        )}
                      </td>
                      <td className="convert__action">
                        {!pending && done?.status !== "confirmed" && (
                          <button
                            className="btn btn--primary btn--sm"
                            disabled={q.status !== "ok" || pendingByToken.has(key)}
                            onClick={() => void sell(h)}
                            title={q.status === "ok" ? "Sell the whole balance for ETH" : "Waiting for a quote"}
                          >
                            {done?.status === "failed" ? "Retry" : "Sell"}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <footer className="convert__foot">
          <button
            className="btn btn--ghost"
            onClick={() => setGeneration((g) => g + 1)}
            disabled={quoting || idle.length === 0}
            title="Ask for fresh quotes"
          >
            <RefreshIcon className={quoting ? "spin" : ""} /> Refresh quotes
          </button>
          <div className="convert__total">
            {sellable.length > 0 && (
              <span className="convert__total-text">
                <span className="mono">≈ {formatEth(totalOutWei, { fine: true })}</span>
                {totalOutUsd !== null && <span className="muted"> ({formatUsd(totalOutUsd)})</span>}
              </span>
            )}
            <button
              className="btn btn--primary"
              onClick={() => void sellAll()}
              disabled={sellable.length === 0}
              title={
                sellable.length === 0 ? "Nothing quoted yet" : "Sell every quoted asset, one transaction after another"
              }
            >
              {sellable.length > 1 ? `Sell all ${sellable.length}` : "Sell everything"}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
