import { useState } from "react";
import {
  DECISION_AXES,
  IMAGE_VERSIONS,
  NAME_VERSIONS,
  PAIR_VERSIONS,
  TICKER_VERSIONS,
  versionOf,
  type DecisionKey,
} from "../../../src/config/decisions.js";
import {
  estimateLaunch,
  formatCost,
  IMAGE_PRICES,
  imageCost,
  imageModeCost,
  namingCost,
  visionCost,
  type ImageModeCost,
} from "../../../src/config/pricing.js";
import type {
  BotMode,
  ImageSource,
  InstanceView,
  RulesView,
  SettingsSeeds,
  SettingsView,
} from "../../../src/dashboard/types.js";
import type { SettingsState } from "../hooks/useSettings.js";
import { rulesCostInput } from "../lib/costs.js";
import { timeAgo } from "../lib/format.js";
import { CreditsChip } from "./CreditsChip.js";
import { AlertIcon } from "./Icons.js";

const SEED_KEYS: (keyof SettingsSeeds)[] = [
  "mode",
  "pairSource",
  "tickerSource",
  "nameSource",
  "imageSource",
  "reuseMissPolicy",
  "reuseMinAthMcap",
  "reuseImageTimeoutMs",
  "liveImageTimeoutMs",
  "generateImageTimeoutMs",
  "claudeModel",
  "imageModel",
];

const DECISION_KEYS: DecisionKey[] = DECISION_AXES.map((a) => a.key);

const MODES: { value: BotMode; label: string; hint: string }[] = [
  { value: "live", label: "Live", hint: "Sends real launch transactions from the hot wallet" },
  { value: "dry-run", label: "Dry run", hint: "Runs the whole pipeline, uploads included, but never sends" },
  { value: "paused", label: "Paused", hint: "Keeps the feed open and ignores every match" },
];

function seedsOf(view: SettingsView): SettingsSeeds {
  const {
    mode,
    pairSource,
    tickerSource,
    nameSource,
    imageSource,
    reuseMissPolicy,
    reuseMinAthMcap,
    reuseImageTimeoutMs,
    liveImageTimeoutMs,
    generateImageTimeoutMs,
    claudeModel,
    imageModel,
  } = view.settings;
  return {
    mode,
    pairSource,
    tickerSource,
    nameSource,
    imageSource,
    reuseMissPolicy,
    reuseMinAthMcap,
    reuseImageTimeoutMs,
    liveImageTimeoutMs,
    generateImageTimeoutMs,
    claudeModel,
    imageModel,
  };
}

/** "no credits", "usually free, up to $0.042 when ...", or "≈ $0.042 per launch". */
export function describeImageCost(cost: ImageModeCost): string {
  const { typical, worst } = cost;
  if (typical.usd === null || worst.usd === null) return "no price on file for this image model";
  if (worst.usd === 0) return "no credits";
  if (typical.usd === 0) return `usually free, up to ${formatCost(worst.usd)} when ${worst.why}`;
  return `≈ ${formatCost(typical.usd)} per launch`;
}

/** One line naming the version in force on each axis, for the collapsed decisions block and the Bot panel. */
export function describeDecisions(s: Pick<SettingsSeeds, DecisionKey>): string {
  return [
    `Pair: ${versionOf(PAIR_VERSIONS, s.pairSource).title}`,
    `Ticker: ${versionOf(TICKER_VERSIONS, s.tickerSource).title}`,
    `Name: ${versionOf(NAME_VERSIONS, s.nameSource).title}`,
    `Image: ${versionOf(IMAGE_VERSIONS, s.imageSource).title}`,
  ].join(" · ");
}

interface Props {
  settings: SettingsState;
  rules: RulesView | null;
  here: InstanceView | null;
}

export function SettingsPanel({ settings, rules, here }: Props) {
  const view = settings.view;
  if (!view) {
    return <p className="muted">{settings.error ?? "Loading settings…"}</p>;
  }
  // Keyed on the revision: a reload after a save or a conflict starts the form over from what is on disk.
  return <SettingsForm key={view.settings.revision} view={view} settings={settings} rules={rules} here={here} />;
}

function SettingsForm({ view, settings, rules, here }: Props & { view: SettingsView }) {
  const [form, setForm] = useState<SettingsSeeds>(() => seedsOf(view));
  const [armed, setArmed] = useState(false);
  const [decisionsOpened, setDecisionsOpened] = useState(false);
  const saved = seedsOf(view);
  const patch: Partial<SettingsSeeds> = {};
  for (const key of SEED_KEYS) {
    if (form[key] !== saved[key]) Object.assign(patch, { [key]: form[key] });
  }
  const dirty = Object.keys(patch).length > 0;
  const goingLive = form.mode === "live" && saved.mode !== "live";
  const canSave = dirty && !settings.saving && (!goingLive || armed);
  // A pending change keeps the block open, so a Reset or a reload never hides what is about to be saved.
  const decisionsDirty = DECISION_KEYS.some((key) => form[key] !== saved[key]);

  const set = <K extends keyof SettingsSeeds>(key: K, value: SettingsSeeds[K]) =>
    setForm((f) => ({ ...f, [key]: value }));
  const number = (key: keyof SettingsSeeds, min: number) => ({
    type: "number" as const,
    min,
    value: String(form[key]),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      const n = Number(e.target.value);
      if (Number.isFinite(n)) set(key, n as never);
    },
  });

  // Costs follow the form, not the file, so the numbers answer "what would this cost" before Save.
  const rulesCosts = rulesCostInput(rules);
  const estimate = estimateLaunch(form, rulesCosts);
  const naming = namingCost(form.claudeModel, form.tickerSource, form.pairSource);
  const vision = visionCost(form.claudeModel);
  const perImage = imageCost(form.imageModel);
  const imageNote = IMAGE_PRICES[form.imageModel]?.note;
  const sourceCost = (source: ImageSource): string =>
    source === "rules"
      ? "each rule's own mode"
      : describeImageCost(imageModeCost(source, form.reuseMissPolicy, form.imageModel));
  const capped = rulesCosts !== null && Boolean(rulesCosts.maxPerHour || rulesCosts.maxPerDay);

  const applied = view.applied;
  const appliedCopy = !here
    ? "No bot is running on this state directory; the next start reads these."
    : applied && applied.revision === view.settings.revision
      ? `Applied by the bot ${timeAgo(applied.appliedAt)}.`
      : `The bot still runs revision ${applied?.revision ?? 0}; it picks this up within a second or two.`;

  /** What sits under each decision select: the version's summary, plus what only this form knows. */
  const decisionHint = (key: DecisionKey): string => {
    switch (key) {
      case "pairSource":
        return versionOf(PAIR_VERSIONS, form.pairSource).summary;
      case "tickerSource":
        return `${versionOf(TICKER_VERSIONS, form.tickerSource).summary}${
          naming === null ? "" : ` ≈ ${formatCost(naming)} per naming call.`
        }`;
      case "nameSource":
        return versionOf(NAME_VERSIONS, form.nameSource).summary;
      case "imageSource":
        return `${
          form.imageSource === "rules"
            ? "Rules keep their own image mode; the Rules block prices each one."
            : `${versionOf(IMAGE_VERSIONS, form.imageSource).summary} Overrides every rule: ${sourceCost(form.imageSource)}.`
        }${form.imageSource === "generate" && !view.env.canGenerate ? " OPENAI_API_KEY is not set, so generation would fail." : ""}`;
    }
  };

  return (
    <form
      className="settings"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave) void settings.save(patch);
      }}
    >
      <div className="settings__status">
        <span className="muted">
          Revision {view.settings.revision}
          {view.settings.updatedAt ? `, saved ${timeAgo(view.settings.updatedAt)}` : ""}
          {view.exists ? "" : " (defaults from .env; nothing saved yet)"}
        </span>
        <span className={applied && applied.revision !== view.settings.revision && here ? "fact__bad" : "muted"}>
          {appliedCopy}
        </span>
        {applied?.liveRefused && here && <span className="fact__bad">Live refused: {applied.liveRefused}</span>}
        {applied?.error && here && <span className="fact__bad">The bot could not read the file: {applied.error}</span>}
      </div>

      <fieldset className="field field--wide">
        <legend className="field__label">Mode</legend>
        <div className="segmented" role="radiogroup" aria-label="Mode">
          {MODES.map((m) => {
            const blocked = m.value === "live" && !view.env.live;
            return (
              <label
                key={m.value}
                className={`segmented__option ${form.mode === m.value ? "segmented__option--on" : ""} ${blocked ? "segmented__option--off" : ""}`}
                title={blocked ? "LIVE=false in this dashboard's .env; a bot started from here cannot send" : m.hint}
              >
                <input
                  type="radio"
                  name="mode"
                  value={m.value}
                  checked={form.mode === m.value}
                  disabled={blocked}
                  onChange={() => set("mode", m.value)}
                />
                {m.label}
              </label>
            );
          })}
        </div>
        <span className="field__hint">
          {MODES.find((m) => m.value === form.mode)?.hint}
          {form.mode === "paused"
            ? ". Paused spends nothing: matches never reach Claude."
            : ". Dry runs spend the same credits as live launches; only the transaction is skipped."}
        </span>
        {goingLive && (
          <label className="banner banner--warn settings__arm">
            <input type="checkbox" checked={armed} onChange={(e) => setArmed(e.target.checked)} />
            <span>
              Switching to live: the bot re-runs its wallet and Privy checks, takes the wallet lock, and from then on
              every match sends a real transaction. Tick to confirm.
            </span>
          </label>
        )}
      </fieldset>

      <div className="settings__grid">
        <label className="field">
          <span className="field__label">
            When gmgn.ai has no match <CreditsChip provider="OpenAI" />
          </span>
          <select
            className="select"
            value={form.reuseMissPolicy}
            onChange={(e) => set("reuseMissPolicy", e.target.value as SettingsSeeds["reuseMissPolicy"])}
          >
            <option value="skip">Skip the launch · no credits</option>
            <option value="fallback">
              Fall back to the cached picture, then generation · up to {formatCost(perImage)} per miss
            </option>
          </select>
          <span className="field__hint">Applies to every launch that runs in reuse mode.</span>
        </label>

        <label className="field">
          <span className="field__label">Minimum all-time-high market cap (USD)</span>
          <input className="input" {...number("reuseMinAthMcap", 0)} />
          <span className="field__hint">A gmgn coin must have reached this to count as proven. No credits.</span>
        </label>

        <label className="field">
          <span className="field__label">gmgn search + download budget (ms)</span>
          <input className="input" {...number("reuseImageTimeoutMs", 1)} />
          <span className="field__hint">gmgn.ai and the download are free; this only bounds the wait.</span>
        </label>

        <label className="field">
          <span className="field__label">Opportunistic generation cap (ms)</span>
          <input className="input" {...number("liveImageTimeoutMs", 1)} />
          <span className="field__hint">
            When a cached rule has no picture for its keyword. A timeout still spends the {formatCost(perImage)}.
          </span>
        </label>

        <label className="field">
          <span className="field__label">Per-tweet generation cap (ms)</span>
          <input className="input" {...number("generateImageTimeoutMs", 1)} />
          <span className="field__hint">For generate mode; gpt-image-1 needs about 15s at medium quality.</span>
        </label>

        <label className="field">
          <span className="field__label">
            Claude model <CreditsChip provider="Anthropic" />
          </span>
          <input className="input mono" value={form.claudeModel} onChange={(e) => set("claudeModel", e.target.value)} />
          <span className="field__hint">
            Names the coin, picks tickers, classifies pictures.{" "}
            {naming === null
              ? "No price on file for this model."
              : `≈ ${formatCost(naming)} per naming call, ≈ ${formatCost(vision)} per picture check.`}
          </span>
        </label>

        <label className="field">
          <span className="field__label">
            Image model <CreditsChip provider="OpenAI" />
          </span>
          <input className="input mono" value={form.imageModel} onChange={(e) => set("imageModel", e.target.value)} />
          <span className="field__hint">
            {perImage === null
              ? "No price on file for this model."
              : `≈ ${formatCost(perImage)} per picture at medium quality, 1024×1024.`}
            {imageNote ? ` ${imageNote}.` : ""}
          </span>
        </label>
      </div>

      <div className="cost" aria-label="Estimated API credits">
        <div className="cost__headline">
          <span className="cost__label">Estimated credits per launch</span>
          <span className="cost__value">
            {estimate.perLaunch.low === null || estimate.perLaunch.high === null
              ? "n/a"
              : estimate.perLaunch.low === estimate.perLaunch.high
                ? `≈ ${formatCost(estimate.perLaunch.low)}`
                : `≈ ${formatCost(estimate.perLaunch.low)} to ${formatCost(estimate.perLaunch.high)}`}
          </span>
          {capped && estimate.perDayMax !== null && (
            <span className="cost__caps">
              at most ≈ {formatCost(estimate.perDayMax)} a day
              {estimate.perHourMax !== null ? ` (≈ ${formatCost(estimate.perHourMax)} an hour)` : ""} at the caps in
              your rules
            </span>
          )}
        </div>
        <ul className="cost__rows">
          <li>
            <span>Naming (Claude, {form.claudeModel})</span>
            <span className="mono">{formatCost(estimate.naming)}</span>
          </li>
          <li>
            <span>Picture check (Claude), on cached-mode launches with a picture and on meme-only rules</span>
            <span className="mono">+ {formatCost(estimate.vision)}</span>
          </li>
          <li>
            <span>
              Picture ({form.imageModel}):{" "}
              {estimate.image
                ? `${estimate.image.typical.why}; at worst ${estimate.image.worst.why}`
                : "varies per rule, see the Rules block"}
            </span>
            <span className="mono">
              {estimate.image
                ? estimate.image.typical.usd === estimate.image.worst.usd
                  ? `+ ${formatCost(estimate.image.typical.usd)}`
                  : `+ ${formatCost(estimate.image.typical.usd)} to ${formatCost(estimate.image.worst.usd)}`
                : `up to + ${formatCost(perImage)}`}
            </span>
          </li>
        </ul>
        {estimate.unknown.length > 0 && (
          <span className="fact__bad">No price on file for {estimate.unknown.join(", ")}; add it in pricing.ts.</span>
        )}
        <span className="cost__note">
          List prices as of {estimate.asOf} and rough token counts, so treat these as ballpark figures. gmgn.ai,
          long.xyz, IPFS and the RPC are free; gas is paid in ETH and counted in the summary above.
        </span>
      </div>

      <details
        className="settings__decisions"
        open={decisionsOpened || decisionsDirty}
        onToggle={(e) => setDecisionsOpened(e.currentTarget.open)}
      >
        <summary>
          <span className="settings__decisions-title">How each coin is decided</span>
          <span className="settings__decisions-summary">{describeDecisions(form)}</span>
        </summary>
        <div className="settings__grid settings__decisions-grid">
          {DECISION_AXES.map((axis) => (
            <label key={axis.key} className="field">
              <span className="field__label">
                {axis.label}
                {axis.key === "imageSource" && <CreditsChip provider="OpenAI" />}
                {axis.key === "tickerSource" && <CreditsChip provider="Anthropic" />}
              </span>
              <select
                className="select"
                value={form[axis.key]}
                onChange={(e) => set(axis.key, e.target.value as never)}
              >
                {axis.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.title} · since {v.since}
                    {axis.key === "imageSource" ? ` · ${sourceCost(v.id as ImageSource)}` : ""}
                  </option>
                ))}
              </select>
              <span className="field__hint">{decisionHint(axis.key)}</span>
            </label>
          ))}
        </div>
      </details>

      {settings.notice && (
        <div className="banner banner--warn" role="alert">
          <AlertIcon />
          <span>{settings.notice}</span>
        </div>
      )}

      <div className="settings__foot">
        <button className="btn btn--primary" type="submit" disabled={!canSave}>
          {settings.saving ? <span className="spinner spinner--light" aria-hidden="true" /> : null}
          Save settings
        </button>
        <button
          className="btn btn--ghost"
          type="button"
          disabled={!dirty || settings.saving}
          onClick={() => {
            setForm(seedsOf(view));
            setArmed(false);
          }}
        >
          Reset
        </button>
        <span className="muted mono settings__file" title={view.file}>
          {view.file}
        </span>
      </div>
    </form>
  );
}
