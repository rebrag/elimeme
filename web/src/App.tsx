import { useCallback, useEffect, useMemo, useState } from "react";
import type { ClaimRecord } from "../../src/dashboard/types.js";
import { api } from "./api/client.js";
import { ClaimHistory } from "./components/ClaimHistory.js";
import { ConvertPanel, holdingsOf } from "./components/ConvertPanel.js";
import { ErrorBanner } from "./components/ErrorBanner.js";
import { SortControl } from "./components/SortControl.js";
import { SummaryHeader } from "./components/SummaryHeader.js";
import { SwapHistory } from "./components/SwapHistory.js";
import { TokenCard } from "./components/TokenCard.js";
import { usePortfolio } from "./hooks/usePortfolio.js";
import { useSwaps } from "./hooks/useSwaps.js";
import { DEFAULT_DIRECTION, isSortKey, sortTokens, type SortDirection, type SortKey } from "./lib/sort.js";

const EXPLORER = "https://robinhoodchain.blockscout.com";
const SORT_STORAGE_KEY = "elimeme.dashboard.sort";

interface SortState {
  key: SortKey;
  direction: SortDirection;
}

function loadSort(): SortState {
  try {
    const raw = localStorage.getItem(SORT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SortState>;
      if (isSortKey(parsed.key) && (parsed.direction === "asc" || parsed.direction === "desc")) {
        return { key: parsed.key, direction: parsed.direction };
      }
    }
  } catch {
    /* storage unavailable or corrupt; fall through to the default */
  }
  return { key: "launched", direction: "desc" };
}

function saveSort(state: SortState): void {
  try {
    localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* best effort */
  }
}

function SkeletonCards() {
  return (
    <div className="grid" aria-busy="true" aria-label="Loading tokens">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="card token-card skeleton-card">
          <div className="skeleton skeleton--avatar" />
          <div className="skeleton skeleton--line" style={{ width: "40%" }} />
          <div className="skeleton skeleton--line" style={{ width: "70%" }} />
          <div className="skeleton skeleton--block" />
        </div>
      ))}
    </div>
  );
}

export function App() {
  const { data, error, loading, refreshing, updatedAt, refresh } = usePortfolio();
  const [claims, setClaims] = useState<ClaimRecord[]>([]);
  const [sort, setSort] = useState<SortState>(loadSort);
  /** When the convert panel was opened (ms), or null while closed; the panel shows sales started since then. */
  const [convertOpenedAt, setConvertOpenedAt] = useState<number | null>(null);
  // A settled sale changed the ETH and token balances; the RPC reflects them as soon as the receipt is in.
  const onSwapSettled = useCallback(() => void refresh(), [refresh]);
  const swaps = useSwaps(onSwapSettled);
  const reloadSwaps = swaps.reload;
  useEffect(() => void reloadSwaps(), [reloadSwaps, data?.summary.generatedAt]);
  const closeConvert = useCallback(() => setConvertOpenedAt(null), []);

  const loadClaims = useCallback(() => {
    api
      .claims()
      .then(setClaims)
      .catch(() => undefined);
  }, []);

  useEffect(loadClaims, [loadClaims, data?.summary.generatedAt]);

  const onClaimed = useCallback(() => {
    // Give long.xyz a moment to re-index the fee balances before pulling fresh numbers.
    setTimeout(() => {
      void refresh();
      loadClaims();
    }, 4000);
    loadClaims();
  }, [refresh, loadClaims]);

  const onSortChange = useCallback(
    (key: SortKey, direction: SortDirection) => {
      // Picking a new key starts from the direction that reads naturally for it; the toggle flips it afterwards.
      const next: SortState = key === sort.key ? { key, direction } : { key, direction: DEFAULT_DIRECTION[key] };
      setSort(next);
      saveSort(next);
    },
    [sort.key],
  );

  const tokens = useMemo(() => (data ? sortTokens(data.tokens, sort.key, sort.direction) : []), [data, sort]);
  const convertible = data ? holdingsOf(data).length > 0 || swaps.pendingByToken.size > 0 : false;

  return (
    <main className="page">
      {error && <ErrorBanner message={error} stale={data !== null} />}
      {data && (
        <SummaryHeader
          summary={data.summary}
          updatedAt={updatedAt}
          refreshing={refreshing}
          onRefresh={() => void refresh()}
          onConvert={() => setConvertOpenedAt(Date.now())}
          convertible={convertible}
          converting={swaps.pendingByToken.size > 0}
          explorerBase={EXPLORER}
        />
      )}
      {convertOpenedAt !== null && data && (
        <ConvertPanel
          portfolio={data}
          swaps={swaps}
          openedAt={convertOpenedAt}
          explorerBase={EXPLORER}
          onClose={closeConvert}
        />
      )}
      {loading && !data ? (
        <SkeletonCards />
      ) : data && data.tokens.length === 0 ? (
        <div className="empty">
          <h2>No launches yet</h2>
          <p>Tokens appear here as soon as the bot launches one. Dry runs are not shown.</p>
        </div>
      ) : (
        data && (
          <>
            <div className="section-head">
              <h2>Launches</h2>
              <span className="muted">
                {data.tokens.length} live
                {data.summary.failedLaunches > 0 ? ` · ${data.summary.failedLaunches} failed` : ""}
              </span>
              <SortControl sortKey={sort.key} direction={sort.direction} onChange={onSortChange} />
            </div>
            <div className="grid">
              {tokens.map((t) => (
                <TokenCard key={t.address} token={t} onClaimed={onClaimed} explorerBase={EXPLORER} />
              ))}
            </div>
            <SwapHistory swaps={swaps.swaps} explorerBase={EXPLORER} />
            <ClaimHistory claims={claims} tokens={data.tokens} explorerBase={EXPLORER} />
          </>
        )
      )}
    </main>
  );
}
