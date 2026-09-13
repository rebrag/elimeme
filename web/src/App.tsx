import { useCallback, useEffect, useState } from "react";
import type { ClaimRecord } from "../../src/dashboard/types.js";
import { api } from "./api/client.js";
import { ClaimHistory } from "./components/ClaimHistory.js";
import { ErrorBanner } from "./components/ErrorBanner.js";
import { SummaryHeader } from "./components/SummaryHeader.js";
import { TokenCard } from "./components/TokenCard.js";
import { usePortfolio } from "./hooks/usePortfolio.js";

const EXPLORER = "https://robinhoodchain.blockscout.com";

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

  return (
    <main className="page">
      {error && <ErrorBanner message={error} stale={data !== null} />}
      {data && (
        <SummaryHeader
          summary={data.summary}
          updatedAt={updatedAt}
          refreshing={refreshing}
          onRefresh={() => void refresh()}
          explorerBase={EXPLORER}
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
            </div>
            <div className="grid">
              {data.tokens.map((t) => (
                <TokenCard key={t.address} token={t} onClaimed={onClaimed} explorerBase={EXPLORER} />
              ))}
            </div>
            <ClaimHistory claims={claims} tokens={data.tokens} explorerBase={EXPLORER} />
          </>
        )
      )}
    </main>
  );
}
