import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FeedItem, FeedTweet } from "../../../src/dashboard/types.js";
import { FEED_PLATFORMS, PLATFORM_NAMES } from "../../../src/feed/platforms.js";
import type { BotState } from "../hooks/useBot.js";
import { useDismiss } from "../hooks/useDismiss.js";
import { useFeed } from "../hooks/useFeed.js";
import { useFeedAlerts } from "../hooks/useFeedAlerts.js";
import { useNow } from "../hooks/useNow.js";
import {
  applyFilters,
  filtersActive,
  KIND_KEYS,
  KIND_LABELS,
  kindKeyOf,
  loadPrefs,
  platformOf,
  savePrefs,
  splitPinned,
  type FeedPrefs,
} from "../lib/feed-prefs.js";
import { timeAgo } from "../lib/format.js";
import { unlock } from "../lib/sounds.js";
import { FeedList, type AccountAction, type Verdict } from "./FeedList.js";
import { FeedSettings } from "./FeedSettings.js";
import { BellIcon, BellOffIcon, FilterIcon, GearIcon, SearchIcon } from "./Icons.js";
import { PlatformIcon } from "./PlatformIcon.js";
import { Panel } from "./Panel.js";

interface Props {
  /** For the bot's verdicts on the posts it saw. */
  bot: BotState;
  hidden?: boolean;
  onDeploy: (tweet: FeedTweet) => void;
}

/** A clock that ticks every second while something needs it (the pin countdown), else stands still. */
function useSecond(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** The toggles: each platform with its count, each kind, and the hidden accounts, in a popover under the button. */
function FeedFilters({
  prefs,
  counts,
  onChange,
  onClose,
}: {
  prefs: FeedPrefs;
  counts: ReadonlyMap<string, number>;
  onChange: (next: FeedPrefs) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, true, onClose);
  const set = (patch: Partial<FeedPrefs["filters"]>) => onChange({ ...prefs, filters: { ...prefs.filters, ...patch } });
  const allOn =
    Object.values(prefs.filters.platforms).every(Boolean) &&
    Object.values(prefs.filters.kinds).every(Boolean) &&
    prefs.filters.hidden.length === 0;
  return (
    <div className="feed-filters" ref={ref} role="dialog" aria-label="Feed filters">
      <div className="feed-filters__group">
        <h3>Platforms</h3>
        <div className="feed-filters__chips">
          {FEED_PLATFORMS.map((p) => (
            <label
              key={p}
              className={`chip chip--link feed-filters__chip${prefs.filters.platforms[p] ? " feed-filters__chip--on" : ""}`}
            >
              <input
                type="checkbox"
                checked={prefs.filters.platforms[p]}
                onChange={(e) => set({ platforms: { ...prefs.filters.platforms, [p]: e.target.checked } })}
              />
              <PlatformIcon platform={p} aria-hidden="true" role={undefined} />
              {PLATFORM_NAMES[p]}
              <span className="feed-filters__count">{counts.get(p) ?? 0}</span>
            </label>
          ))}
        </div>
      </div>
      <div className="feed-filters__group">
        <h3>Kinds</h3>
        <div className="feed-filters__chips">
          {KIND_KEYS.map((k) => (
            <label
              key={k}
              className={`chip chip--link feed-filters__chip${prefs.filters.kinds[k] ? " feed-filters__chip--on" : ""}`}
            >
              <input
                type="checkbox"
                checked={prefs.filters.kinds[k]}
                onChange={(e) => set({ kinds: { ...prefs.filters.kinds, [k]: e.target.checked } })}
              />
              {KIND_LABELS[k]}
              <span className="feed-filters__count">{counts.get(k) ?? 0}</span>
            </label>
          ))}
        </div>
      </div>
      {prefs.filters.hidden.length > 0 && (
        <div className="feed-filters__group">
          <h3>Hidden accounts</h3>
          <div className="feed-filters__chips">
            {prefs.filters.hidden.map((h) => (
              <button
                key={h}
                type="button"
                className="chip chip--link"
                title={`Show @${h} again`}
                onClick={() => set({ hidden: prefs.filters.hidden.filter((x) => x !== h) })}
              >
                @{h} ×
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="feed-filters__foot">
        <button
          type="button"
          className="link-btn"
          disabled={allOn}
          onClick={() =>
            onChange({
              ...prefs,
              filters: {
                ...prefs.filters,
                platforms: { ...prefs.filters.platforms, ...Object.fromEntries(FEED_PLATFORMS.map((p) => [p, true])) },
                kinds: { ...prefs.filters.kinds, ...Object.fromEntries(KIND_KEYS.map((k) => [k, true])) },
                hidden: [],
              },
            })
          }
        >
          Show everything
        </button>
      </div>
    </div>
  );
}

/**
 * The dashboard's own feed: every post j7tracker delivers, from X and the other platforms, the deletions, profile
 * changes and follows, with the bot's verdict on each post it saw; filters, search, alerts and pins on top.
 */
export function FeedPanel({ bot, hidden = false, onDeploy }: Props) {
  const feed = useFeed();
  const [prefs, setPrefs] = useState<FeedPrefs>(loadPrefs);
  const [search, setSearch] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const closeFilters = useCallback(() => setFiltersOpen(false), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const update = useCallback((next: FeedPrefs) => {
    setPrefs(next);
    savePrefs(next);
  }, []);
  const lastAlert = useFeedAlerts(prefs, search);
  const now = useNow();

  const outcomes = useMemo(() => {
    const map = new Map<string, Verdict>();
    for (const t of bot.data?.here?.recentTweets ?? [])
      map.set(t.id, { rule: t.rule, outcome: t.outcome, detail: t.detail });
    return map;
  }, [bot.data]);

  const filtered = useMemo(() => applyFilters(feed.items, prefs, search), [feed.items, prefs, search]);
  const anyPins = useMemo(() => Object.values(prefs.accounts).some((a) => a.pin), [prefs.accounts]);
  const second = useSecond(anyPins);
  const { pinned, rest } = useMemo(
    () => splitPinned(filtered, prefs, anyPins ? second : now),
    [filtered, prefs, anyPins, second, now],
  );
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of feed.items) {
      const p = platformOf(item);
      map.set(p, (map.get(p) ?? 0) + 1);
      const k = kindKeyOf(item);
      if (k) map.set(k, (map.get(k) ?? 0) + 1);
    }
    return map;
  }, [feed.items]);
  const known = useMemo(() => {
    const handles = new Set<string>();
    for (const item of feed.items) handles.add(item.type === "post" ? item.authorHandle : item.author.handle);
    return [...handles].sort();
  }, [feed.items]);

  const onAccount = useCallback(
    (action: AccountAction, handle: string) => {
      const account = prefs.accounts[handle] ?? { sound: null, color: null, pin: false };
      if (action === "hide") {
        update({ ...prefs, filters: { ...prefs.filters, hidden: [...new Set([...prefs.filters.hidden, handle])] } });
        return;
      }
      const next = { ...account };
      if (action === "pin") next.pin = true;
      if (action === "unpin") next.pin = false;
      if (action === "alert") next.sound = null;
      if (action === "mute") next.sound = "none";
      update({ ...prefs, accounts: { ...prefs.accounts, [handle]: next } });
    },
    [prefs, update],
  );

  const toggleSound = useCallback(async () => {
    const enabled = !prefs.sound.enabled;
    if (enabled) await unlock();
    update({ ...prefs, sound: { ...prefs.sound, enabled } });
  }, [prefs, update]);

  const status = feed.status;
  // The newest item's own time: the status object only travels when the socket's state changes.
  const lastAt = feed.items[0]?.receivedAt ?? status?.lastItemAt ?? null;
  const active = filtersActive(prefs);
  const narrowed = filtered.length !== feed.items.length;
  const hint = (
    <>
      {feed.streaming === "connecting" && !status ? (
        <span className="muted">connecting…</span>
      ) : feed.streaming === "reconnecting" ? (
        <span className="fact__bad">dashboard stream lost, reconnecting…</span>
      ) : status?.connected ? (
        <span className="fact__ok">connected</span>
      ) : (
        <span className="fact__bad" title={status?.error ?? undefined}>
          {status?.error?.startsWith("J7_JWT") ? "no J7_JWT" : "disconnected"}
        </span>
      )}
      {lastAt ? <span className="muted"> · last {timeAgo(lastAt, now)}</span> : null}
      <span className="muted">
        {" · "}
        {narrowed ? `${filtered.length} of ${feed.items.length}` : feed.items.length}
      </span>
    </>
  );

  const actions = (
    <>
      <label className="feed__search">
        <SearchIcon aria-hidden="true" />
        <input
          type="search"
          className="input"
          placeholder="Search"
          aria-label="Search the feed"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>
      <span className="feed__filters-anchor">
        <button
          type="button"
          className={`icon-btn${active > 0 ? " icon-btn--active" : ""}`}
          title="Filters: platforms, kinds, hidden accounts"
          aria-label="Filters"
          aria-expanded={filtersOpen}
          aria-pressed={active > 0}
          onClick={() => setFiltersOpen((o) => !o)}
        >
          <FilterIcon />
          {active > 0 && <span className="icon-btn__count">{active}</span>}
        </button>
        {filtersOpen && <FeedFilters prefs={prefs} counts={counts} onChange={update} onClose={closeFilters} />}
      </span>
      <button
        type="button"
        className={`icon-btn${prefs.sound.enabled ? " icon-btn--active" : ""}`}
        title={prefs.sound.enabled ? "Sound alerts are on" : "Turn sound alerts on"}
        aria-label={prefs.sound.enabled ? "Turn sound alerts off" : "Turn sound alerts on"}
        aria-pressed={prefs.sound.enabled}
        onClick={() => void toggleSound()}
      >
        {prefs.sound.enabled ? <BellIcon /> : <BellOffIcon />}
      </button>
      <button
        type="button"
        className="icon-btn"
        title="Feed settings: sounds, accounts, keywords, pins"
        aria-label="Feed settings"
        onClick={() => setSettingsOpen(true)}
      >
        <GearIcon />
      </button>
    </>
  );

  return (
    <Panel title="Feed" className="feed-panel" hidden={hidden} hint={hint} actions={actions}>
      <p className="visually-hidden" aria-live="polite" data-testid="feed-alert">
        {lastAlert?.text ?? ""}
      </p>
      {feed.items.length === 0 ? (
        <p className="feed__empty muted">
          {status?.error?.startsWith("J7_JWT")
            ? "Set J7_JWT in .env to stream the feed here; the dashboard opens its own connection to j7tracker."
            : status?.error && !status.connected
              ? `Not connected: ${status.error}`
              : feed.streaming === "connecting"
                ? "Connecting to the feed…"
                : "No posts yet. They appear here as j7tracker delivers them."}
        </p>
      ) : filtered.length === 0 ? (
        <p className="feed__empty muted">
          Nothing matches the filters
          {search ? ` or the search "${search}"` : ""}.{" "}
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              setSearch("");
              update({
                ...prefs,
                filters: {
                  platforms: {
                    ...prefs.filters.platforms,
                    ...Object.fromEntries(FEED_PLATFORMS.map((p) => [p, true])),
                  },
                  kinds: { ...prefs.filters.kinds, ...Object.fromEntries(KIND_KEYS.map((k) => [k, true])) },
                  hidden: [],
                },
              });
            }}
          >
            Show everything
          </button>
        </p>
      ) : (
        <div className="feed__body">
          {pinned.length > 0 && (
            <FeedList
              items={pinned}
              now={second}
              prefs={prefs}
              outcomes={outcomes}
              pinned
              onDeploy={onDeploy}
              onAccount={onAccount}
            />
          )}
          <FeedList
            items={rest}
            now={now}
            prefs={prefs}
            outcomes={outcomes}
            onDeploy={onDeploy}
            onAccount={onAccount}
          />
        </div>
      )}
      {settingsOpen && <FeedSettings prefs={prefs} known={known} onChange={update} onClose={closeSettings} />}
    </Panel>
  );
}

export type { FeedItem };
