import { useCallback, useEffect, useMemo, useState } from "react";
import { estimateLaunch } from "../../src/config/pricing.js";
import type { ClaimRecord } from "../../src/dashboard/types.js";
import { api } from "./api/client.js";
import { BotPanel } from "./components/BotPanel.js";
import { ClaimHistory } from "./components/ClaimHistory.js";
import { ConvertPanel, holdingsOf } from "./components/ConvertPanel.js";
import { ErrorBanner } from "./components/ErrorBanner.js";
import { HowItWorks } from "./components/HowItWorks.js";
import { LogTail } from "./components/LogTail.js";
import { OpsBlock } from "./components/OpsBlock.js";
import { RulesEditor } from "./components/RulesEditor.js";
import { SettingsPanel } from "./components/SettingsPanel.js";
import { SortControl } from "./components/SortControl.js";
import { SummaryHeader } from "./components/SummaryHeader.js";
import { SwapHistory } from "./components/SwapHistory.js";
import { TokenCard } from "./components/TokenCard.js";
import { useBot } from "./hooks/useBot.js";
import { usePortfolio } from "./hooks/usePortfolio.js";
import { useRules } from "./hooks/useRules.js";
import { useSettings } from "./hooks/useSettings.js";
import { useSwaps } from "./hooks/useSwaps.js";
import { rulesCostInput } from "./lib/costs.js";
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

  // The bot's own status, and the two files that configure it. Each file reloads when the running bot reports
  // that it has picked up a newer version, so a change made elsewhere shows up here without a refresh.
  const bot = useBot();
  const here = bot.data?.here ?? null;
  const settings = useSettings(`${here?.pid ?? "none"}:${here?.settings.revision ?? 0}`);
  const rules = useRules(`${here?.pid ?? "none"}:${here?.rules.mtimeMs ?? 0}`);
  const [logOpen, setLogOpen] = useState(false);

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
      <BotPanel
        bot={bot}
        estimate={settings.view ? estimateLaunch(settings.view.settings, rulesCostInput(rules.view)) : null}
      />
      <section className="ops" aria-label="Bot configuration">
        <OpsBlock
          title="Settings"
          summary={
            settings.view
              ? `${settings.view.settings.mode} · images: ${settings.view.settings.imageSource === "rules" ? "per rule" : settings.view.settings.imageSource}`
              : ""
          }
        >
          <SettingsPanel settings={settings} rules={rules.view} here={here} />
        </OpsBlock>
        <OpsBlock
          title="Rules"
          summary={
            rules.view ? `${rules.view.rules.length} rules${rules.view.resolved.ok ? "" : " · file rejected"}` : ""
          }
        >
          <RulesEditor rules={rules} settings={settings.view?.settings ?? null} />
        </OpsBlock>
        <OpsBlock title="Log" summary={here ? "live" : "last run"} onToggle={setLogOpen}>
          <LogTail pid={here?.pid ?? null} open={logOpen} />
        </OpsBlock>
        <OpsBlock title="How a coin is made" summary="">
          <HowItWorks settings={settings.view} rules={rules.view} here={here} />
        </OpsBlock>
      </section>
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
