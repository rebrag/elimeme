import { useState } from "react";
import { LAUNCH_SCORE_MIN } from "../../../src/config/judge.js";
import { formatCost, imageModeCost, visionCost } from "../../../src/config/pricing.js";
import { RULE_DEFAULTS } from "../../../src/config/rules-defaults.js";
import type {
  InstanceView,
  RawRule,
  RawRulesDefaults,
  RulesView,
  SettingsSeeds,
} from "../../../src/dashboard/types.js";
import type { RulesState } from "../hooks/useRules.js";
import { feedHandles, ruleHandles, unseenOnFeed, untrackedReason } from "../lib/feed.js";
import { timeAgo } from "../lib/format.js";
import { CreditsChip } from "./CreditsChip.js";
import { AlertIcon, SearchIcon } from "./Icons.js";
import { describeImageCost } from "./SettingsPanel.js";

type ImageMode = NonNullable<RawRule["image"]>;

/** A change to one rule; an undefined value removes that key from the yaml. */
type RulePatch = { [K in keyof RawRule]?: RawRule[K] | undefined };

interface DraftRule extends RawRule {
  /** Position in the loaded file, null for a rule added in this session. */
  index: number | null;
  /** Stable identity for React while rows move around. */
  key: string;
}

interface Draft {
  defaults: RawRulesDefaults | null;
  rules: DraftRule[];
}

const IMAGE_MODES: { value: ImageMode | ""; label: string }[] = [
  { value: "", label: "cached (default)" },
  { value: "cached", label: "cached" },
  { value: "generate", label: "generate" },
  { value: "tweet", label: "tweet" },
  { value: "reuse", label: "reuse (gmgn.ai)" },
];

/** The `pair` value that lets the namer pick the pair per post. */
const AUTO_PAIR = "auto";

function isAutoPair(pair: string | undefined): boolean {
  return (pair ?? "").toLowerCase() === AUTO_PAIR;
}

/**
 * The pair dropdown: every long.xyz pair, plus `auto` (the namer picks per post) where that is allowed, plus
 * an empty choice labelled `blank` where the field may be left unset. A value the list does not know (an address,
 * a pair since delisted) stays selectable so the file is not rewritten by merely opening the form.
 */
function PairSelect({
  value,
  pairs,
  onChange,
  auto = false,
  blank,
  disabled = false,
}: {
  value: string | undefined;
  pairs: RulesView["pairs"];
  onChange: (value: string | undefined) => void;
  auto?: boolean;
  blank?: string | undefined;
  disabled?: boolean;
}) {
  const current = value ?? "";
  const known = current === "" || (auto && isAutoPair(current)) || pairs.some((p) => p.symbol === current);
  return (
    <select
      className="select"
      value={current}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value || undefined)}
    >
      {blank !== undefined ? <option value="">{blank}</option> : !known && <option value="">choose…</option>}
      {!known && current !== "" && <option value={current}>{current}</option>}
      {auto && <option value={AUTO_PAIR}>auto · the namer picks the pair the post is about</option>}
      {pairs.map((p) => (
        <option key={p.symbol} value={p.symbol} disabled={!p.available}>
          {p.symbol} · {p.name}
          {p.available ? "" : " (unavailable)"}
        </option>
      ))}
    </select>
  );
}

function draftOf(view: RulesView): Draft {
  return {
    defaults: view.defaults ? { ...view.defaults } : null,
    rules: view.rules.map((r, index) => ({ ...r, index, key: `file-${index}` })),
  };
}

/** Removes the keys whose value is undefined, so a cleared field is dropped from the yaml rather than written blank. */
function compact<T extends object>(value: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = v;
  return out as T;
}

function numberOr(value: string): number | undefined {
  if (value.trim() === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function describeGates(r: RawRule): string[] {
  const out: string[] = [];
  if (r.includeReplies) out.push("replies");
  if (r.includeQuotes) out.push("quotes");
  if (r.includeRetweets) out.push("retweets");
  if (r.requireMeme) out.push("meme only");
  else if (r.requireImage) out.push("image only");
  if (r.minWords) out.push(`${r.minWords}+ words`);
  if (r.minScore !== undefined) out.push(r.minScore === 0 ? "never refused" : `score ${r.minScore}+`);
  return out;
}

interface Props {
  rules: RulesState;
  /** The settings in force: the global image override, the miss policy and the models that set the prices. */
  settings: SettingsSeeds | null;
  /** The bot on this state directory, whose feed says which accounts j7tracker carries; null when none runs. */
  here: InstanceView | null;
}

/** The credit cost of a rule's own image mode, given the settings' models and miss policy. */
function ruleImageCost(rule: RawRule, settings: SettingsSeeds | null): string | null {
  if (!settings) return null;
  return describeImageCost(imageModeCost(rule.image ?? "cached", settings.reuseMissPolicy, settings.imageModel));
}

/** Whether a rule answers a search: its handle or pattern, the handles it is limited to, its pair, keyword or id. */
export function ruleMatches(rule: RawRule, query: string): boolean {
  const q = query.trim().replace(/^@/, "").toLowerCase();
  if (q === "") return true;
  const haystack = [rule.handle, rule.pattern, ...(rule.handles ?? []), rule.pair, rule.keyword, rule.id, rule.image]
    .filter((v): v is string => typeof v === "string" && v !== "")
    .map((v) => v.toLowerCase());
  return haystack.some((v) => v.includes(q));
}

function whoOf(rule: RawRule): string {
  return ruleHandles(rule)
    .map((h) => `@${h}`)
    .join(", ");
}

/** Why a rule shows "not seen in feed": what the bot has and has not received, and what that means. */
function unseenTitle(rule: RawRule, here: InstanceView): string {
  const checked = here.feed.tracking.checkedAt !== null;
  return (
    `j7tracker has not delivered a post from ${whoOf(rule)} since the bot started ${timeAgo(here.startedAt)}, so ` +
    "this rule cannot fire yet. " +
    (checked
      ? "The bot checked with j7tracker: the account is on this login's feed, it just has not posted."
      : "The bot has not yet checked with j7tracker whether the account is on this login's feed.")
  );
}

/** Why a rule shows "not on j7tracker": the server's own reason, and what to do about it. */
function untrackedTitle(rule: RawRule, reason: string): string {
  return (
    `The bot asked j7tracker to add ${whoOf(rule)} to this login's feed and was refused: ${reason} ` +
    "Until the account is on the feed this rule cannot fire. j7tracker adds accounts other users track for free; " +
    "a brand new account needs a private slot, earned with deploys made through j7tracker or bought there."
  );
}

/**
 * A rule's cooldowns as the bot applies them: the rule's own figure, else the file's default, else the loader's.
 * `own` says whether the rule set it, so the list can show an inherited figure fainter.
 */
function effectiveCooldowns(rule: RawRule, defaults: RawRulesDefaults | null) {
  return {
    author: {
      minutes: rule.cooldownMinutes ?? defaults?.cooldownMinutes ?? RULE_DEFAULTS.cooldownMinutes,
      own: rule.cooldownMinutes !== undefined,
    },
    rule: {
      minutes: rule.ruleCooldownMinutes ?? defaults?.ruleCooldownMinutes ?? RULE_DEFAULTS.ruleCooldownMinutes,
      own: rule.ruleCooldownMinutes !== undefined,
    },
  };
}

export function RulesEditor({ rules, settings, here }: Props) {
  const view = rules.view;
  // The search outlives a save, which re-keys the form below.
  const [query, setQuery] = useState("");
  if (!view) return <p className="muted">{rules.error ?? "Loading rules…"}</p>;
  // Keyed on the etag: a save or a reload after a conflict starts the editor over from the file.
  return (
    <RulesForm
      key={view.etag}
      view={view}
      rules={rules}
      settings={settings}
      here={here}
      query={query}
      onQuery={setQuery}
    />
  );
}

function RulesForm({
  view,
  rules,
  settings,
  here,
  query,
  onQuery,
}: Props & { view: RulesView; query: string; onQuery: (query: string) => void }) {
  const imageSource = settings?.imageSource ?? null;
  // Which accounts the feed has carried since the bot started; null while no connected bot can say.
  const seen = feedHandles(here);
  const vision = settings ? visionCost(settings.claudeModel) : null;
  const [draft, setDraft] = useState<Draft>(() => draftOf(view));
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [mode, setMode] = useState<"table" | "raw">("table");
  const [raw, setRaw] = useState(view.raw);
  const [added, setAdded] = useState(0);
  const dirty = mode === "raw" ? raw !== view.raw : JSON.stringify(draft) !== JSON.stringify(draftOf(view));

  const setRule = (key: string, patch: RulePatch) =>
    setDraft((d) => ({
      ...d,
      rules: d.rules.map((r) => (r.key === key ? compact({ ...r, ...patch } as DraftRule) : r)),
    }));
  const move = (key: string, delta: number) =>
    setDraft((d) => {
      const i = d.rules.findIndex((r) => r.key === key);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= d.rules.length) return d;
      const next = d.rules.slice();
      const [row] = next.splice(i, 1);
      next.splice(j, 0, row as DraftRule);
      return { ...d, rules: next };
    });
  const remove = (key: string) => setDraft((d) => ({ ...d, rules: d.rules.filter((r) => r.key !== key) }));
  // A new rule goes to the top, next to the button that made it and first in priority until it is moved.
  const add = () => {
    const key = `new-${added}`;
    setAdded((n) => n + 1);
    setDraft((d) => ({
      ...d,
      rules: [{ key, index: null, type: "account", handle: "", pair: view.pairs[0]?.symbol ?? "" }, ...d.rules],
    }));
    setExpanded((s) => new Set(s).add(key));
  };
  const toggle = (key: string) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const setDefault = <K extends keyof RawRulesDefaults>(key: K, value: RawRulesDefaults[K] | undefined) =>
    setDraft((d) => ({ ...d, defaults: compact({ ...(d.defaults ?? {}), [key]: value }) }));

  const submit = () => {
    if (mode === "raw") void rules.saveRaw(raw);
    else {
      void rules.save({
        defaults: draft.defaults,
        rules: draft.rules.map(({ key: _key, ...r }) => compact(r)),
      });
    }
  };

  const overridden = imageSource !== null && imageSource !== "rules";
  // The list keeps every rule's position and the arrows move by one file position, so reordering waits for a
  // cleared search rather than hopping over hidden rows.
  const searching = query.trim() !== "";
  const shown = searching ? draft.rules.filter((r) => ruleMatches(r, query)) : draft.rules;

  return (
    <div className="rules">
      <div className="rules__status">
        {view.resolved.ok ? (
          <span className="fact__ok">File loads: {view.resolved.ids.length} rules</span>
        ) : (
          <span className="fact__bad">
            <AlertIcon /> The file does not load, so the bot keeps its previous rules: {view.resolved.error}
          </span>
        )}
        <span className="muted rules__saved" title={view.file}>
          saved {timeAgo(new Date(view.mtimeMs).toISOString())} · <span className="mono">{view.file}</span>
        </span>
        {mode === "table" && (
          <label className="rules__search">
            <SearchIcon aria-hidden="true" />
            <input
              className="input"
              type="search"
              value={query}
              onChange={(e) => onQuery(e.target.value)}
              placeholder="Search handle, pattern, pair, keyword…"
              aria-label="Search rules"
            />
            {searching && (
              <span className="muted rules__search-count">
                {shown.length} of {draft.rules.length}
              </span>
            )}
          </label>
        )}
        <div className="rules__mode">
          <button
            className={`btn btn--sm ${mode === "table" ? "btn--success" : "btn--ghost"}`}
            type="button"
            onClick={() => setMode("table")}
          >
            Table
          </button>
          <button
            className={`btn btn--sm ${mode === "raw" ? "btn--success" : "btn--ghost"}`}
            type="button"
            onClick={() => setMode("raw")}
          >
            Raw YAML
          </button>
        </div>
      </div>

      <div className="settings__foot">
        <button className="btn btn--primary" type="button" onClick={submit} disabled={!dirty || rules.saving}>
          {rules.saving ? <span className="spinner spinner--light" aria-hidden="true" /> : null}
          {mode === "raw" ? "Save YAML" : "Save rules"}
        </button>
        <button
          className="btn btn--ghost"
          type="button"
          disabled={!dirty || rules.saving}
          onClick={() => {
            setDraft(draftOf(view));
            setRaw(view.raw);
          }}
        >
          Reset
        </button>
        {mode === "table" && (
          <button className="btn btn--ghost" type="button" onClick={add}>
            + Add rule
          </button>
        )}
        <span
          className="muted rules__hint"
          title="First match wins: the order here is the priority. Saves are validated before they touch the file."
        >
          First match wins: the order here is the priority. Saves are validated before they touch the file.
        </span>
      </div>

      {rules.notice && (
        <div className="banner banner--error" role="alert">
          <AlertIcon />
          <span>{rules.notice}</span>
        </div>
      )}

      {overridden && (
        <div className="banner banner--warn">
          <AlertIcon />
          <span>
            The global image source is set to "{imageSource}", so each rule's own image mode below is ignored until it
            is set back to "per rule" in Settings.
          </span>
        </div>
      )}

      {mode === "raw" ? (
        <textarea
          className="textarea mono"
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
          spellCheck={false}
          aria-label="rules.yaml"
        />
      ) : (
        <>
          <details className="rules__defaults">
            <summary>Defaults</summary>
            <div className="settings__grid">
              <label className="field">
                <span className="field__label">Author cooldown (min)</span>
                <input
                  className="input"
                  type="number"
                  min={0}
                  step={1}
                  value={draft.defaults?.cooldownMinutes ?? ""}
                  onChange={(e) => setDefault("cooldownMinutes", numberOr(e.target.value))}
                />
              </label>
              <label className="field">
                <span className="field__label">Rule cooldown (min)</span>
                <input
                  className="input"
                  type="number"
                  min={0}
                  step={1}
                  value={draft.defaults?.ruleCooldownMinutes ?? ""}
                  onChange={(e) => setDefault("ruleCooldownMinutes", numberOr(e.target.value))}
                />
              </label>
              <label className="field">
                <span className="field__label">Max per hour</span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  step={1}
                  value={draft.defaults?.maxPerHour ?? ""}
                  onChange={(e) => setDefault("maxPerHour", numberOr(e.target.value))}
                />
              </label>
              <label className="field">
                <span className="field__label">Max per day</span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  step={1}
                  value={draft.defaults?.maxPerDay ?? ""}
                  onChange={(e) => setDefault("maxPerDay", numberOr(e.target.value))}
                />
              </label>
              <label className="field">
                <span className="field__label">Fallback pair for auto rules</span>
                <PairSelect
                  value={draft.defaults?.fallbackPair}
                  pairs={view.pairs}
                  blank="none set"
                  onChange={(v) => setDefault("fallbackPair", v)}
                />
              </label>
              <label className="field field--wide">
                <span className="field__label">Description template</span>
                <input
                  className="input"
                  value={draft.defaults?.description ?? ""}
                  placeholder="Launched the moment @{handle} tweeted. {tweetUrl}"
                  onChange={(e) => setDefault("description", e.target.value || undefined)}
                />
              </label>
              <div className="field field--wide field--row">
                {(["includeReplies", "includeQuotes", "includeRetweets"] as const).map((k) => (
                  <label key={k} className="check">
                    <input
                      type="checkbox"
                      checked={draft.defaults?.[k] ?? false}
                      onChange={(e) => setDefault(k, e.target.checked || undefined)}
                    />
                    {k.replace("include", "").toLowerCase()} by default
                  </label>
                ))}
              </div>
            </div>
          </details>

          {searching && shown.length === 0 && <p className="muted rules__none">No rule matches "{query.trim()}".</p>}
          <ol className="rules__list">
            {shown.map((r) => {
              const i = draft.rules.indexOf(r);
              const cooldowns = effectiveCooldowns(r, draft.defaults);
              return (
                <li key={r.key} className={`rule ${expanded.has(r.key) ? "rule--open" : ""}`}>
                  <div className="rule__row">
                    <span className="rule__pos mono">{i + 1}</span>
                    <span className="rule__who">
                      {r.type === "account" ? (
                        <span className="mono">@{r.handle || "?"}</span>
                      ) : (
                        <>
                          <span className="mono">/{r.pattern || "?"}/</span>
                          <span className="muted">
                            {" "}
                            {r.handles?.length ? `on @${r.handles.join(", @")}` : "on every account"}
                          </span>
                        </>
                      )}
                    </span>
                    {here && untrackedReason(r, here) !== null ? (
                      <span className="chip chip--untracked" title={untrackedTitle(r, untrackedReason(r, here) ?? "")}>
                        <AlertIcon /> not on j7tracker
                      </span>
                    ) : here && unseenOnFeed(r, seen) ? (
                      <span className="chip chip--unseen" title={unseenTitle(r, here)}>
                        not seen in feed
                      </span>
                    ) : null}
                    <span
                      className="badge badge--pair"
                      title={
                        isAutoPair(r.pair)
                          ? `The namer picks the pair the post is about; ${r.fallbackPair ?? draft.defaults?.fallbackPair ?? "no pair"} when it finds none`
                          : undefined
                      }
                    >
                      {isAutoPair(r.pair)
                        ? `auto → ${r.fallbackPair ?? draft.defaults?.fallbackPair ?? "?"}`
                        : r.pair || "?"}
                    </span>
                    <span className="rule__keyword muted" title={r.keyword}>
                      {r.keyword ?? ""}
                    </span>
                    <span
                      className={`chip ${overridden ? "chip--off" : ""}`}
                      title={
                        overridden
                          ? `overridden by "${imageSource}"`
                          : `image mode: ${ruleImageCost(r, settings) ?? "cost unknown"}`
                      }
                    >
                      {r.image ?? "cached"}
                      {!overridden &&
                      (r.image === "generate" || (r.image === "reuse" && settings?.reuseMissPolicy === "fallback"))
                        ? ` · ${ruleImageCost(r, settings)}`
                        : ""}
                    </span>
                    {describeGates(r).map((g) => (
                      <span
                        key={g}
                        className={g === "meme only" ? "chip chip--credits" : "chip"}
                        title={
                          g === "meme only"
                            ? `one Claude vision call per matching tweet (≈ ${formatCost(vision)}), spent even when the launch is then skipped`
                            : undefined
                        }
                      >
                        {g === "meme only" && vision !== null ? `meme only · ≈ ${formatCost(vision)}/tweet` : g}
                      </span>
                    ))}
                    <span
                      className="rule__cooldowns muted"
                      title={`Cooldowns: this author waits ${cooldowns.author.minutes} min between launches${cooldowns.author.own ? "" : " (default)"}; this rule waits ${cooldowns.rule.minutes} min${cooldowns.rule.own ? "" : " (default)"}. Faint figures come from the defaults.`}
                    >
                      author{" "}
                      <span className={cooldowns.author.own ? undefined : "rule__inherited"}>
                        {cooldowns.author.minutes}m
                      </span>{" "}
                      · rule{" "}
                      <span className={cooldowns.rule.own ? undefined : "rule__inherited"}>
                        {cooldowns.rule.minutes}m
                      </span>
                    </span>
                    <span className="rule__actions">
                      <button
                        className="icon-btn"
                        type="button"
                        onClick={() => move(r.key, -1)}
                        disabled={i === 0 || searching}
                        title={searching ? "Clear the search to reorder" : "Move up (higher priority)"}
                        aria-label="Move up"
                      >
                        ↑
                      </button>
                      <button
                        className="icon-btn"
                        type="button"
                        onClick={() => move(r.key, 1)}
                        disabled={i === draft.rules.length - 1 || searching}
                        title={searching ? "Clear the search to reorder" : "Move down"}
                        aria-label="Move down"
                      >
                        ↓
                      </button>
                      <button className="btn btn--ghost btn--sm" type="button" onClick={() => toggle(r.key)}>
                        {expanded.has(r.key) ? "Close" : "Edit"}
                      </button>
                      <button
                        className="icon-btn icon-btn--danger"
                        type="button"
                        onClick={() => remove(r.key)}
                        title="Delete rule"
                        aria-label="Delete rule"
                      >
                        ×
                      </button>
                    </span>
                  </div>
                  {expanded.has(r.key) && (
                    <RuleFields
                      rule={r}
                      pairs={view.pairs}
                      defaultFallbackPair={draft.defaults?.fallbackPair}
                      settings={settings}
                      onChange={(patch) => setRule(r.key, patch)}
                    />
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
    </div>
  );
}

function RuleFields({
  rule,
  pairs,
  defaultFallbackPair,
  settings,
  onChange,
}: {
  rule: DraftRule;
  pairs: RulesView["pairs"];
  defaultFallbackPair: string | undefined;
  settings: SettingsSeeds | null;
  onChange: (patch: RulePatch) => void;
}) {
  const modeCost = (mode: ImageMode): string =>
    settings ? ` · ${describeImageCost(imageModeCost(mode, settings.reuseMissPolicy, settings.imageModel))}` : "";
  const vision = settings ? visionCost(settings.claudeModel) : null;
  const check = (key: keyof RawRule) => ({
    type: "checkbox" as const,
    checked: Boolean(rule[key]),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => onChange({ [key]: e.target.checked || undefined }),
  });
  return (
    <div className="rule__fields settings__grid">
      <label className="field">
        <span className="field__label">Type</span>
        <select
          className="select"
          value={rule.type}
          onChange={(e) => {
            const type = e.target.value as RawRule["type"];
            onChange(
              type === "account"
                ? { type, pattern: undefined, handles: undefined, handle: rule.handle ?? "" }
                : { type, handle: undefined, pattern: rule.pattern ?? "" },
            );
          }}
        >
          <option value="account">account: every post by one handle</option>
          <option value="keyword">keyword: posts matching a pattern</option>
        </select>
      </label>
      {rule.type === "account" ? (
        <label className="field">
          <span className="field__label">Handle</span>
          <input
            className="input mono"
            value={rule.handle ?? ""}
            onChange={(e) => onChange({ handle: e.target.value })}
            placeholder="elonmusk"
          />
        </label>
      ) : (
        <>
          <label className="field">
            <span className="field__label">Pattern (regex, case-insensitive)</span>
            <input
              className="input mono"
              value={rule.pattern ?? ""}
              onChange={(e) => onChange({ pattern: e.target.value })}
            />
          </label>
          <label className="field">
            <span className="field__label">Only these handles (comma separated)</span>
            <input
              className="input mono"
              value={rule.handles?.join(", ") ?? ""}
              onChange={(e) => {
                const list = e.target.value
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean);
                onChange({ handles: list.length ? list : undefined });
              }}
            />
          </label>
        </>
      )}
      <label className="field">
        <span className="field__label">Pair (numeraire)</span>
        <PairSelect
          value={rule.pair}
          pairs={pairs}
          auto
          onChange={(v) =>
            // A fixed pair has no fallback; leaving one behind would make the file fail to load.
            onChange(isAutoPair(v) ? { pair: v ?? "" } : { pair: v ?? "", fallbackPair: undefined })
          }
        />
      </label>
      {isAutoPair(rule.pair) && (
        <label className="field">
          <span className="field__label">Fallback pair (when the post has no company in it)</span>
          <PairSelect
            value={rule.fallbackPair}
            pairs={pairs}
            blank={defaultFallbackPair ? `default · ${defaultFallbackPair}` : "no default set: choose one"}
            onChange={(v) => onChange({ fallbackPair: v })}
          />
        </label>
      )}
      <label className="field">
        <span className="field__label">Keyword (theme for the cached picture, naming hint)</span>
        <input
          className="input"
          value={rule.keyword ?? ""}
          onChange={(e) => onChange({ keyword: e.target.value || undefined })}
        />
      </label>
      <label className="field">
        <span className="field__label">
          Image mode <CreditsChip provider="OpenAI" />
        </span>
        <select
          className="select"
          value={rule.image ?? ""}
          onChange={(e) => onChange({ image: (e.target.value || undefined) as ImageMode | undefined })}
        >
          {IMAGE_MODES.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
              {modeCost(m.value || "cached")}
            </option>
          ))}
        </select>
        <span className="field__hint">
          {settings && settings.imageSource !== "rules"
            ? `Ignored while the global image source is "${settings.imageSource}".`
            : "A cached-mode tweet with a picture also costs one Claude check to spot an animal."}
        </span>
      </label>
      <label className="field">
        <span className="field__label">Minimum words</span>
        <input
          className="input"
          type="number"
          min={0}
          step={1}
          value={rule.minWords ?? ""}
          onChange={(e) => onChange({ minWords: numberOr(e.target.value) })}
        />
      </label>
      <label className="field">
        <span className="field__label">Funny score needed</span>
        <input
          className="input"
          type="number"
          min={0}
          max={10}
          step={1}
          value={rule.minScore ?? ""}
          placeholder={String(LAUNCH_SCORE_MIN)}
          onChange={(e) => onChange({ minScore: numberOr(e.target.value) })}
        />
        <span className="field__hint">
          {rule.minScore === 0
            ? "0: the judge never refuses this rule; every match launches with its score on the card."
            : `Out of 10, judged with zero context. Blank uses the default of ${LAUNCH_SCORE_MIN}; 0 switches the judge off for an author whose audience buys on the name.`}
        </span>
      </label>
      <label className="field">
        <span className="field__label">Author cooldown (min)</span>
        <input
          className="input"
          type="number"
          min={0}
          step={1}
          value={rule.cooldownMinutes ?? ""}
          placeholder="default"
          onChange={(e) => onChange({ cooldownMinutes: numberOr(e.target.value) })}
        />
      </label>
      <label className="field">
        <span className="field__label">Rule cooldown (min)</span>
        <input
          className="input"
          type="number"
          min={0}
          step={1}
          value={rule.ruleCooldownMinutes ?? ""}
          placeholder="default"
          onChange={(e) => onChange({ ruleCooldownMinutes: numberOr(e.target.value) })}
        />
      </label>
      <div className="field field--wide field--row">
        <label className="check">
          <input {...check("includeReplies")} /> replies
        </label>
        <label className="check">
          <input {...check("includeQuotes")} /> quotes
        </label>
        <label className="check">
          <input {...check("includeRetweets")} /> retweets
        </label>
        <label className="check">
          <input {...check("requireImage")} /> needs an image
        </label>
        <label className="check">
          <input {...check("requireMeme")} /> needs a meme
          <CreditsChip provider="Anthropic" detail={`≈ ${formatCost(vision)} per matching tweet, launched or not`} />
        </label>
      </div>
      <label className="field field--wide">
        <span className="field__label">Description template</span>
        <input
          className="input"
          value={rule.description ?? ""}
          placeholder="default"
          onChange={(e) => onChange({ description: e.target.value || undefined })}
        />
      </label>
      <label className="field">
        <span className="field__label">Fallback image file</span>
        <input
          className="input mono"
          value={rule.fallbackImage ?? ""}
          onChange={(e) => onChange({ fallbackImage: e.target.value || undefined })}
        />
      </label>
      <label className="field">
        <span className="field__label">Rule id (optional)</span>
        <input
          className="input mono"
          value={rule.id ?? ""}
          onChange={(e) => onChange({ id: e.target.value || undefined })}
        />
      </label>
    </div>
  );
}
