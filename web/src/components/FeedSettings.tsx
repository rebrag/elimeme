import { useRef, useState, type FormEvent } from "react";
import {
  HIGHLIGHT_COLORS,
  normalizeHandle,
  normalizePrefs,
  SOUND_IDS,
  type AccountPref,
  type FeedPrefs,
  type HighlightColor,
  type KeywordPref,
  type SoundChoice,
  type SoundId,
} from "../lib/feed-prefs.js";
import { play, SOUND_LABELS, speak, unlock } from "../lib/sounds.js";
import { DownloadIcon, PlayIcon, TrashIcon, UploadIcon } from "./Icons.js";
import { Modal } from "./Modal.js";

interface Props {
  prefs: FeedPrefs;
  /** Handles the feed has delivered, offered while typing one. */
  known: readonly string[];
  onChange: (next: FeedPrefs) => void;
  /** Must be stable: the modal binds Escape to it. */
  onClose: () => void;
}

function SoundSelect({ value, onChange, id }: { value: SoundChoice; onChange: (v: SoundChoice) => void; id?: string }) {
  return (
    <select
      id={id}
      className="select"
      value={value ?? "default"}
      onChange={(e) => onChange(e.target.value === "default" ? null : (e.target.value as SoundChoice))}
    >
      <option value="default">Default</option>
      {SOUND_IDS.map((s) => (
        <option key={s} value={s}>
          {SOUND_LABELS[s]}
        </option>
      ))}
      <option value="speak">Speak</option>
      <option value="none">Silent</option>
    </select>
  );
}

function ColorSelect({
  value,
  onChange,
}: {
  value: HighlightColor | null;
  onChange: (v: HighlightColor | null) => void;
}) {
  return (
    <select
      className={`select feed-settings__color${value ? ` feed-settings__color--${value}` : ""}`}
      value={value ?? "none"}
      onChange={(e) => onChange(e.target.value === "none" ? null : (e.target.value as HighlightColor))}
    >
      <option value="none">No color</option>
      {HIGHLIGHT_COLORS.map((c) => (
        <option key={c} value={c}>
          {c}
        </option>
      ))}
    </select>
  );
}

/** Sounds, per-account sounds and colors, keyword alerts, pins, and the list as a file. */
export function FeedSettings({ prefs, known, onChange, onClose }: Props) {
  const [handle, setHandle] = useState("");
  const [word, setWord] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const setSound = (patch: Partial<FeedPrefs["sound"]>) => onChange({ ...prefs, sound: { ...prefs.sound, ...patch } });
  const setAccount = (h: string, patch: Partial<AccountPref>) =>
    onChange({ ...prefs, accounts: { ...prefs.accounts, [h]: { ...prefs.accounts[h]!, ...patch } } });
  const removeAccount = (h: string) => {
    const accounts = { ...prefs.accounts };
    delete accounts[h];
    onChange({ ...prefs, accounts });
  };
  const setKeyword = (i: number, patch: Partial<KeywordPref>) =>
    onChange({ ...prefs, keywords: prefs.keywords.map((k, j) => (j === i ? { ...k, ...patch } : k)) });

  const test = async (sound: SoundId | "speak") => {
    await unlock();
    if (sound === "speak") speak("Elon Musk posted", prefs.sound.volume);
    else play(sound, prefs.sound.volume);
  };

  const addAccount = (e: FormEvent) => {
    e.preventDefault();
    const h = normalizeHandle(handle);
    if (!h) return;
    onChange({
      ...prefs,
      accounts: { ...prefs.accounts, [h]: prefs.accounts[h] ?? { sound: null, color: null, pin: false } },
    });
    setHandle("");
  };

  const addKeyword = (e: FormEvent) => {
    e.preventDefault();
    const w = word.trim();
    if (!w || prefs.keywords.some((k) => k.word.toLowerCase() === w.toLowerCase())) return;
    onChange({ ...prefs, keywords: [...prefs.keywords, { word: w, match: "contains", sound: null, color: null }] });
    setWord("");
  };

  const exportPrefs = () => {
    const blob = new Blob([JSON.stringify(prefs, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "elimeme-feed-alerts.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const importPrefs = async (picked: File | undefined) => {
    if (!picked) return;
    try {
      const parsed: unknown = JSON.parse(await picked.text());
      const next = normalizePrefs(parsed);
      onChange(next);
      setNote(`Imported ${Object.keys(next.accounts).length} accounts and ${next.keywords.length} keywords.`);
    } catch {
      setNote("That file is not a feed settings export.");
    }
  };

  const accounts = Object.entries(prefs.accounts).sort(([a], [b]) => a.localeCompare(b));

  return (
    <Modal title="Feed settings" className="feed-settings" onClose={onClose}>
      <div className="settings">
        <section className="feed-settings__section">
          <h3>Sounds</h3>
          <div className="settings__grid">
            <label className="field">
              <span className="field__label">Alerts</span>
              <select
                className="select"
                value={prefs.sound.enabled ? "on" : "off"}
                onChange={(e) => {
                  if (e.target.value === "on") void unlock();
                  setSound({ enabled: e.target.value === "on" });
                }}
              >
                <option value="on">On</option>
                <option value="off">Off</option>
              </select>
            </label>
            <label className="field">
              <span className="field__label">Sound for</span>
              <select
                className="select"
                value={prefs.sound.mode}
                onChange={(e) => setSound({ mode: e.target.value === "all" ? "all" : "listed" })}
              >
                <option value="listed">Listed accounts and keywords only</option>
                <option value="all">Every post (listed ones with their own sound)</option>
              </select>
            </label>
            <label className="field">
              <span className="field__label">Default sound</span>
              <span className="feed-settings__row">
                <select
                  className="select"
                  value={prefs.sound.defaultSound}
                  onChange={(e) => setSound({ defaultSound: e.target.value as SoundId })}
                >
                  {SOUND_IDS.map((s) => (
                    <option key={s} value={s}>
                      {SOUND_LABELS[s]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => void test(prefs.sound.defaultSound)}
                >
                  <PlayIcon /> Test
                </button>
              </span>
            </label>
            <label className="field">
              <span className="field__label">Volume · {Math.round(prefs.sound.volume * 100)}%</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={prefs.sound.volume}
                onChange={(e) => setSound({ volume: Number(e.target.value) })}
              />
            </label>
            <label className="check field--wide">
              <input
                type="checkbox"
                checked={prefs.sound.speak}
                onChange={(e) => setSound({ speak: e.target.checked })}
              />
              Speak instead of the default sound ("Elon Musk posted")
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => void test("speak")}>
                <PlayIcon /> Test
              </button>
            </label>
          </div>
        </section>

        <section className="feed-settings__section">
          <h3>Accounts</h3>
          <p className="field__hint">
            Each listed account sounds and colors its rows; pinned accounts stay at the top for a while.
          </p>
          <form className="feed-settings__add" onSubmit={addAccount}>
            <input
              className="input"
              list="feed-known-handles"
              placeholder="@handle"
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              aria-label="Account handle"
            />
            <datalist id="feed-known-handles">
              {known.map((h) => (
                <option key={h} value={h} />
              ))}
            </datalist>
            <button type="submit" className="btn btn--ghost btn--sm" disabled={!normalizeHandle(handle)}>
              Add
            </button>
          </form>
          {accounts.length > 0 && (
            <div className="table-wrap">
              <table className="table feed-settings__table">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Sound</th>
                    <th>Color</th>
                    <th>Pin</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {accounts.map(([h, a]) => (
                    <tr key={h}>
                      <td className="mono">@{h}</td>
                      <td>
                        <SoundSelect value={a.sound} onChange={(sound) => setAccount(h, { sound })} />
                      </td>
                      <td>
                        <ColorSelect value={a.color} onChange={(color) => setAccount(h, { color })} />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          checked={a.pin}
                          aria-label={`Pin @${h}`}
                          onChange={(e) => setAccount(h, { pin: e.target.checked })}
                        />
                      </td>
                      <td className="table__actions">
                        <button
                          type="button"
                          className="icon-btn icon-btn--danger"
                          title={`Remove @${h}`}
                          aria-label={`Remove @${h}`}
                          onClick={() => removeAccount(h)}
                        >
                          <TrashIcon />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="feed-settings__section">
          <h3>Keywords</h3>
          <p className="field__hint">
            A post that says a word sounds and marks it. "Exact" matches the word on its own only.
          </p>
          <form className="feed-settings__add" onSubmit={addKeyword}>
            <input
              className="input"
              placeholder="word or phrase"
              value={word}
              onChange={(e) => setWord(e.target.value)}
              aria-label="Keyword"
            />
            <button type="submit" className="btn btn--ghost btn--sm" disabled={!word.trim()}>
              Add
            </button>
          </form>
          {prefs.keywords.length > 0 && (
            <div className="table-wrap">
              <table className="table feed-settings__table">
                <thead>
                  <tr>
                    <th>Word</th>
                    <th>Match</th>
                    <th>Sound</th>
                    <th>Color</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {prefs.keywords.map((k, i) => (
                    <tr key={k.word}>
                      <td>{k.word}</td>
                      <td>
                        <select
                          className="select"
                          value={k.match}
                          onChange={(e) => setKeyword(i, { match: e.target.value === "exact" ? "exact" : "contains" })}
                        >
                          <option value="contains">Contains</option>
                          <option value="exact">Exact</option>
                        </select>
                      </td>
                      <td>
                        <SoundSelect value={k.sound} onChange={(sound) => setKeyword(i, { sound })} />
                      </td>
                      <td>
                        <ColorSelect value={k.color} onChange={(color) => setKeyword(i, { color })} />
                      </td>
                      <td className="table__actions">
                        <button
                          type="button"
                          className="icon-btn icon-btn--danger"
                          title={`Remove "${k.word}"`}
                          aria-label={`Remove "${k.word}"`}
                          onClick={() => onChange({ ...prefs, keywords: prefs.keywords.filter((_, j) => j !== i) })}
                        >
                          <TrashIcon />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="feed-settings__section">
          <h3>Pins</h3>
          <label className="field feed-settings__pin">
            <span className="field__label">Seconds a pinned account's post stays at the top</span>
            <input
              type="number"
              className="input"
              min={5}
              max={600}
              value={prefs.pinSeconds}
              onChange={(e) =>
                onChange({ ...prefs, pinSeconds: Math.min(600, Math.max(5, Math.round(Number(e.target.value) || 25))) })
              }
            />
          </label>
        </section>

        <section className="feed-settings__foot">
          <button type="button" className="btn btn--ghost btn--sm" onClick={exportPrefs}>
            <DownloadIcon /> Export
          </button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => file.current?.click()}>
            <UploadIcon /> Import
          </button>
          <input
            ref={file}
            type="file"
            accept="application/json"
            hidden
            onChange={(e) => {
              void importPrefs(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <span className="field__hint">Kept in this browser only.{note ? ` ${note}` : ""}</span>
        </section>
      </div>
    </Modal>
  );
}
