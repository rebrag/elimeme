import { useCallback, useEffect, useMemo, useState } from "react";
import { estimateLaunch, formatCost, refusalsCost } from "../../src/config/pricing.js";
import type { ClaimRecord } from "../../src/dashboard/types.js";
import { api } from "./api/client.js";
import { BotPanel } from "./components/BotPanel.js";
import { BottomNav } from "./components/BottomNav.js";
import { ClaimAllPanel } from "./components/ClaimAllPanel.js";
import { ClaimHistory } from "./components/ClaimHistory.js";
import { ConvertPanel, holdingsOf } from "./components/ConvertPanel.js";
import { ErrorBanner } from "./components/ErrorBanner.js";
import { HowItWorks } from "./components/HowItWorks.js";
import { LaunchViewToggle, loadLaunchView, saveLaunchView, type LaunchView } from "./components/LaunchViewToggle.js";
import { LogTail } from "./components/LogTail.js";
import { Modal } from "./components/Modal.js";
import { Panel } from "./components/Panel.js";
import { RulesEditor } from "./components/RulesEditor.js";
import { SettingsPanel } from "./components/SettingsPanel.js";
import { SortControl } from "./components/SortControl.js";
import { SummaryStats } from "./components/SummaryStats.js";
import { SwapHistory } from "./components/SwapHistory.js";
import { TokenCard } from "./components/TokenCard.js";
import { TopBar } from "./components/TopBar.js";
import { useBot } from "./hooks/useBot.js";
import { useMediaQuery } from "./hooks/useMediaQuery.js";
import { usePortfolio } from "./hooks/usePortfolio.js";
import { useRules } from "./hooks/useRules.js";
import { useSettings } from "./hooks/useSettings.js";
import { useSwaps } from "./hooks/useSwaps.js";
import { claimableRows } from "./lib/claims.js";
import { rulesCostInput } from "./lib/costs.js";
import { DEFAULT_DIRECTION, isSortKey, sortTokens, type SortDirection, type SortKey } from "./lib/sort.js";
import { DESKTOP_QUERY, effectiveView, isQuadrant, loadView, saveView, type Quadrant, type View } from "./lib/views.js";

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

type Dialog = "settings" | "help" | null;

export function App() {
  const { data, error, loading, refreshing, updatedAt, refresh } = usePortfolio();
  const [claims, setClaims] = useState<ClaimRecord[]>([]);
  const [sort, setSort] = useState<SortState>(loadSort);
  /** Which list the Launches panel shows: the coins on chain, or the ideas the judge refused. */
  const [launchView, setLaunchView] = useState<LaunchView>(loadLaunchView);
  const onLaunchView = useCallback((next: LaunchView) => {
    setLaunchView(next);
    saveLaunchView(next);
  }, []);
  /** When the convert panel was opened (ms), or null while closed; the panel shows sales started since then. */
  const [convertOpenedAt, setConvertOpenedAt] = useState<number | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  // A settled sale changed the ETH and token balances; the RPC reflects them as soon as the receipt is in.
  const onSwapSettled = useCallback(() => void refresh(), [refresh]);
  const swaps = useSwaps(onSwapSettled);
  const reloadSwaps = swaps.reload;
  useEffect(() => void reloadSwaps(), [reloadSwaps, data?.summary.generatedAt]);
  const closeConvert = useCallback(() => setConvertOpenedAt(null), []);
  const [claimAllOpen, setClaimAllOpen] = useState(false);
  const closeClaimAll = useCallback(() => setClaimAllOpen(false), []);
  const closeDialog = useCallback(() => setDialog(null), []);
  const openSettings = useCallback(() => setDialog("settings"), []);
  const openHelp = useCallback(() => setDialog("help"), []);

  // What the bottom bar picked, and what that means on this screen: desktop shows the three panels together, a
  // phone shows one of them at a time.
  const [view, setView] = useState<View>(loadView);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const effective = effectiveView(view, desktop);
  const onSelectView = useCallback((next: View) => {
    setView(next);
    saveView(next);
  }, []);
  const quadHidden = (q: Quadrant) => !(effective === "overview" || effective === q);

  // The bot's own status, and the two files that configure it. Each file reloads when the running bot reports
  // that it has picked up a newer version, so a change made elsewhere shows up here without a refresh.
  const bot = useBot();
  const here = bot.data?.here ?? null;
  const settings = useSettings(`${here?.pid ?? "none"}:${here?.settings.revision ?? 0}`);
  const rules = useRules(`${here?.pid ?? "none"}:${here?.rules.mtimeMs ?? 0}`);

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
  const claimable = data ? claimableRows(data, claims).length > 0 : false;
  const claiming = claims.some((c) => c.status === "pending");

  const rulesHint = rules.view
    ? `${rules.view.rules.length} rules${rules.view.resolved.ok ? "" : " · file rejected"}`
    : "";
  const launchesHint = data
    ? `${data.tokens.length} live${data.summary.failedLaunches > 0 ? ` · ${data.summary.failedLaunches} failed` : ""}`
    : "";
  // What judging the refused ideas cost: one naming call each, priced by the model that judged it.
  const refusedCost = data ? refusalsCost(data.refused.map((r) => r.model)) : null;
  const refusedHint = data
    ? data.refused.length === 0
      ? "none refused yet"
      : `${data.refused.length} refused · ≈ ${formatCost(refusedCost)} in Claude credits judging them`
    : "";
  const settingsHint = settings.view
    ? `${settings.view.settings.mode} · images: ${settings.view.settings.imageSource === "rules" ? "per rule" : settings.view.settings.imageSource}`
    : "";

  return (
    <div className="app">
      <TopBar
        summary={data?.summary ?? null}
        updatedAt={updatedAt}
        refreshing={refreshing}
        onRefresh={() => void refresh()}
        onClaimAll={() => setClaimAllOpen(true)}
        claimable={claimable}
        claiming={claiming}
        onConvert={() => setConvertOpenedAt(Date.now())}
        convertible={convertible}
        converting={swaps.pendingByToken.size > 0}
        explorerBase={EXPLORER}
        onOpenSettings={openSettings}
        onOpenHelp={openHelp}
      />
      <div className="app__alert">{error && <ErrorBanner message={error} stale={data !== null} />}</div>

      <main className="app__content">
        {/* The panels stay mounted whatever is on screen, so an unsaved rule edit survives a look at the log. */}
        <div className="quad" hidden={!(effective === "overview" || isQuadrant(effective))}>
          <BotPanel
            bot={bot}
            estimate={settings.view ? estimateLaunch(settings.view.settings, rulesCostInput(rules.view)) : null}
            hidden={quadHidden("bot")}
          />
          <Panel
            title="Summary"
            className="summary"
            hint={data ? "fees, holdings and gas in USD" : "loading…"}
            hidden={quadHidden("summary")}
          >
            {data ? <SummaryStats summary={data.summary} /> : <p className="muted">Loading…</p>}
          </Panel>
          <Panel
            title="Launches"
            className="launches"
            hint={launchView === "refused" ? refusedHint : launchesHint}
            actions={
              <>
                <LaunchViewToggle
                  view={launchView}
                  counts={{ launched: data?.tokens.length ?? 0, refused: data?.refused.length ?? 0 }}
                  onChange={onLaunchView}
                />
                {launchView === "launched" && tokens.length > 0 && (
                  <SortControl sortKey={sort.key} direction={sort.direction} onChange={onSortChange} />
                )}
              </>
            }
            hidden={quadHidden("launches")}
          >
            {loading && !data ? (
              <SkeletonCards />
            ) : launchView === "refused" ? (
              data && data.refused.length === 0 ? (
                <div className="empty">
                  <h2>Nothing refused yet</h2>
                  <p>
                    Ideas the judge scores below the bar land here with the ticker, the joke and why it fell short. Only
                    the naming call is spent on them; nothing is drawn or uploaded.
                  </p>
                </div>
              ) : (
                data && (
                  <div className="grid">
                    {data.refused.map((r) => (
                      <TokenCard key={r.id} token={r} onClaimed={onClaimed} explorerBase={EXPLORER} />
                    ))}
                  </div>
                )
              )
            ) : data && data.tokens.length === 0 ? (
              <div className="empty">
                <h2>No launches yet</h2>
                <p>Tokens appear here as soon as the bot launches one. Dry runs are not shown.</p>
              </div>
            ) : (
              data && (
                <div className="grid">
                  {tokens.map((t) => (
                    <TokenCard key={t.address} token={t} onClaimed={onClaimed} explorerBase={EXPLORER} />
                  ))}
                </div>
              )
            )}
          </Panel>
        </div>

        <Panel title="Rules" hint={rulesHint} hidden={effective !== "rules"} fill>
          <RulesEditor rules={rules} settings={settings.view?.settings ?? null} here={here} />
        </Panel>

        {effective === "log" && (
          <Panel title="Log" hint={here ? "live" : "last run"} fill>
            <LogTail pid={here?.pid ?? null} open />
          </Panel>
        )}

        {effective === "history" && (
          <div className="view view--history">
            {swaps.swaps.length === 0 && claims.length === 0 ? (
              <div className="empty">
                <h2>No history yet</h2>
                <p>Conversions to ETH and fee claims sent from this dashboard appear here.</p>
              </div>
            ) : (
              <>
                <SwapHistory swaps={swaps.swaps} explorerBase={EXPLORER} />
                {data && <ClaimHistory claims={claims} tokens={data.tokens} explorerBase={EXPLORER} />}
              </>
            )}
          </div>
        )}
      </main>

      <BottomNav view={effective} desktop={desktop} onSelect={onSelectView} />

      {claimAllOpen && data && (
        <ClaimAllPanel
          portfolio={data}
          claims={claims}
          explorerBase={EXPLORER}
          onProgress={onClaimed}
          onClose={closeClaimAll}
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
      {dialog === "settings" && (
        <Modal
          title="Settings"
          intro={settingsHint ? <p className="modal__intro">{settingsHint}</p> : undefined}
          onClose={closeDialog}
        >
          <SettingsPanel settings={settings} rules={rules.view} here={here} />
        </Modal>
      )}
      {dialog === "help" && (
        <Modal title="How a coin is made" onClose={closeDialog}>
          <HowItWorks settings={settings.view} rules={rules.view} here={here} />
        </Modal>
      )}
    </div>
  );
}
