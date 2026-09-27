import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type {
  DeployIdeas,
  DeployRecord,
  DeployStep,
  FeedTweet,
  Summary,
  RulesView,
  StagedImage,
  StagedSource,
  TickerCheck,
} from "../../../src/dashboard/types.js";
import { api } from "../api/client.js";
import { useDeploy } from "../hooks/useDeploy.js";
import { formatCount, formatEth, formatUsd, shortAddress } from "../lib/format.js";
import {
  AlertIcon,
  CheckIcon,
  ExternalIcon,
  LaunchIcon,
  LinkIcon,
  SearchIcon,
  SparkleIcon,
  UploadIcon,
} from "./Icons.js";
import { Modal } from "./Modal.js";
import { PlatformIcon } from "./PlatformIcon.js";
import { TweetAvatar } from "./TweetPreview.js";

/** long.xyz's limits: 40 characters for a name, 15 letters for a ticker. */
const NAME_MAX = 40;
const TICKER_MAX = 15;
const PAIR_STORAGE_KEY = "elimeme.deploy.pair";
const TICKER_DEBOUNCE_MS = 400;

const STEP_COPY: Record<DeployStep, string> = {
  queued: "Queued",
  "upload-image": "Uploading the picture",
  "upload-metadata": "Uploading the metadata",
  prepare: "Preparing the launch with long.xyz",
  broadcast: "Broadcasting the transaction",
  confirmed: "Confirming",
  done: "Done",
};
const LIVE_STEPS: DeployStep[] = [
  "queued",
  "upload-image",
  "upload-metadata",
  "prepare",
  "broadcast",
  "confirmed",
  "done",
];
const DRY_STEPS: DeployStep[] = ["queued", "upload-image", "upload-metadata", "prepare", "done"];

const SOURCE_TAG: Record<StagedSource, string> = {
  tweet: "tweet",
  parent: "parent",
  avatar: "avatar",
  upload: "upload",
  url: "url",
  generated: "AI",
  found: "gmgn",
};

/** The ticker the name suggests: its letters, upper-cased, cut to the limit. */
export function tickerFromName(name: string): string {
  return name
    .toUpperCase()
    .replace(/[^A-Z]/g, "")
    .slice(0, TICKER_MAX);
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|\s)(\S)/g, (_, sp: string, c: string) => sp + c.toUpperCase());
}

/** X serves a 48px avatar to the feed; the same file exists at 400px. */
function largeAvatar(url: string): string {
  return url.replace(/_normal(\.[a-z]+)?$/i, "_400x400$1");
}

/** A picture the page can show before it is staged: the tweet's, the parent's, or the author's. */
interface RemotePicture {
  url: string;
  source: "tweet" | "parent" | "avatar";
}

interface Props {
  tweet: FeedTweet;
  /** The pairs the rules file knows, with availability; null while the rules load. */
  pairs: RulesView["pairs"] | null;
  /** LIVE in the dashboard's environment; without it the deploy is a dry run. */
  live: boolean;
  canGenerate: boolean;
  /** A live bot shares the wallet: its own launch in the same moment would collide with this one. */
  botLive: boolean;
  summary: Summary | null;
  explorerBase: string;
  onClose: () => void;
  onDeployed: (deploy: DeployRecord) => void;
}

/**
 * Launch a coin by hand from a feed tweet: pick or make a picture, name it (the namer can suggest), check the
 * ticker against the factory, choose the pair, and send. Enter deploys.
 */
export function TokenDeploy({
  tweet,
  pairs,
  live,
  canGenerate,
  botLive,
  summary,
  explorerBase,
  onClose,
  onDeployed,
}: Props) {
  const [name, setName] = useState("");
  const [ticker, setTicker] = useState("");
  const [autoTicker, setAutoTicker] = useState(true);
  const [website, setWebsite] = useState("");
  const [pair, setPair] = useState<string>(() => {
    try {
      return localStorage.getItem(PAIR_STORAGE_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [ideas, setIdeas] = useState<DeployIdeas | null>(null);
  const [ideasBusy, setIdeasBusy] = useState(false);
  const [ideasError, setIdeasError] = useState<string | null>(null);
  /** The factory's answer for the last ticker asked about; only counts while it is still the ticker in the box. */
  const [checked, setChecked] = useState<TickerCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  /** Pictures staged on the server, in the order they were added; the remote ones once picked. */
  const [staged, setStaged] = useState<StagedImage[]>([]);
  const [stagedByUrl, setStagedByUrl] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [stagingUrl, setStagingUrl] = useState<string | null>(null);
  const [imageBusy, setImageBusy] = useState<"upload" | "url" | "generate" | "logos" | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [urlOpen, setUrlOpen] = useState(false);
  const [urlText, setUrlText] = useState("");
  /** The scene Generate asks for, once edited by hand; until then it follows the suggestion or the name. */
  const [sceneEdit, setSceneEdit] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const deploy = useDeploy(onDeployed);

  const available = useMemo(() => (pairs ?? []).filter((p) => p.available), [pairs]);
  // The pair: what the namer chose, else the last one used here, else the first available.
  const pairSymbol = available.some((p) => p.symbol === pair) ? pair : (available[0]?.symbol ?? "");
  // A retweet's feed record names the reposter; the coin is about the post, so the writer is shown and pictured.
  const writer = tweet.originalAuthor
    ? {
        authorName: tweet.originalAuthor.name,
        authorHandle: tweet.originalAuthor.handle,
        avatarUrl: tweet.originalAuthor.avatarUrl,
      }
    : tweet;
  const remote = useMemo<RemotePicture[]>(() => {
    const out: RemotePicture[] = tweet.mediaUrls.map((url) => ({ url, source: "tweet" }));
    for (const url of tweet.parent?.mediaUrls ?? []) out.push({ url, source: "parent" });
    if (writer.avatarUrl) out.push({ url: largeAvatar(writer.avatarUrl), source: "avatar" });
    return out;
  }, [tweet, writer.avatarUrl]);

  const effectiveTicker = autoTicker ? tickerFromName(name) : ticker;
  const trimmedName = name.trim();

  // The ticker is checked against the factory a moment after typing stops.
  useEffect(() => {
    if (!effectiveTicker) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setChecking(true);
      setCheckFailed(false);
      api
        .checkTicker(effectiveTicker, ctrl.signal)
        .then((c) => {
          if (!ctrl.signal.aborted) setChecked(c);
        })
        .catch(() => {
          if (!ctrl.signal.aborted) setCheckFailed(true);
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setChecking(false);
        });
    }, TICKER_DEBOUNCE_MS);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [effectiveTicker]);
  const check = checked && checked.normalized === effectiveTicker ? checked : null;

  const stagedSelected = selected ? staged.find((s) => s.id === selected) : undefined;
  const tickerOk = check !== null && check.normalized === effectiveTicker && check.available;
  const nameOk = trimmedName.length > 0 && trimmedName.length <= NAME_MAX;
  const busy = deploy.phase === "submitting" || deploy.phase === "pending";
  const settled = deploy.phase === "confirmed" || (deploy.phase === "failed" && deploy.deploy !== null);
  const canDeploy = nameOk && tickerOk && stagedSelected !== undefined && pairSymbol !== "" && !busy && !settled;

  const choosePair = (symbol: string) => {
    setPair(symbol);
    try {
      localStorage.setItem(PAIR_STORAGE_KEY, symbol);
    } catch {
      /* best effort */
    }
  };

  const failure = (err: unknown): string => (err instanceof Error ? err.message : String(err));

  const addStaged = useCallback((images: StagedImage[], select = true) => {
    setStaged((s) => [...s, ...images.filter((i) => !s.some((x) => x.id === i.id))]);
    const first = images[0];
    if (select && first) setSelected(first.id);
  }, []);

  /** A remote picture is copied to the server the first time it is picked, then chosen by its staged id. */
  const pickRemote = async (p: RemotePicture) => {
    const known = stagedByUrl[p.url];
    if (known) {
      setSelected(known);
      return;
    }
    setStagingUrl(p.url);
    setImageError(null);
    try {
      const image = await api.stageImageUrl(p.url, p.source);
      setStagedByUrl((m) => ({ ...m, [p.url]: image.id }));
      addStaged([image]);
    } catch (err) {
      setImageError(failure(err));
    } finally {
      setStagingUrl(null);
    }
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setImageBusy("upload");
    setImageError(null);
    try {
      addStaged([await api.uploadImage(file)]);
    } catch (err) {
      setImageError(failure(err));
    } finally {
      setImageBusy(null);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const addUrl = async () => {
    const url = urlText.trim();
    if (!url) return;
    setImageBusy("url");
    setImageError(null);
    try {
      addStaged([await api.stageImageUrl(url, "url")]);
      setUrlText("");
      setUrlOpen(false);
    } catch (err) {
      setImageError(failure(err));
    } finally {
      setImageBusy(null);
    }
  };

  // What Generate draws: the chosen suggestion's scene, else the name, unless the box was edited by hand.
  const candidate = ideas?.candidates.find((c) => c.name === trimmedName);
  const autoScene = candidate?.imagePrompt ?? (trimmedName ? `${trimmedName}, as a memecoin logo` : tweet.text);
  const scene = sceneEdit ?? autoScene;

  const generate = async () => {
    if (!scene.trim() || !pairSymbol) return;
    setImageBusy("generate");
    setImageError(null);
    try {
      addStaged([await api.generateImage(tweet.id, scene.trim(), pairSymbol)]);
    } catch (err) {
      setImageError(failure(err));
    } finally {
      setImageBusy(null);
    }
  };

  const findLogos = async () => {
    if (!trimmedName || !effectiveTicker) return;
    setImageBusy("logos");
    setImageError(null);
    try {
      const found = await api.findLogos(tweet.id, trimmedName, effectiveTicker);
      if (found.length === 0) setImageError(`gmgn.ai has no proven coin named like "${trimmedName}"`);
      addStaged(found, selected === null);
    } catch (err) {
      setImageError(failure(err));
    } finally {
      setImageBusy(null);
    }
  };

  const suggest = async () => {
    setIdeasBusy(true);
    setIdeasError(null);
    try {
      const next = await api.deployIdeas(tweet.id, pairSymbol || undefined);
      setIdeas(next);
      const first = next.candidates[0];
      if (first && !trimmedName) {
        setName(first.name);
        setAutoTicker(false);
        setTicker(first.ticker);
      }
      if (!pair) choosePair(next.pair);
    } catch (err) {
      setIdeasError(failure(err));
    } finally {
      setIdeasBusy(false);
    }
  };

  const applyCandidate = (candidateName: string) => {
    const c = ideas?.candidates.find((x) => x.name === candidateName);
    if (!c) return;
    setName(c.name);
    setAutoTicker(false);
    setTicker(c.ticker);
  };

  const chip = (transform: (n: string) => string) => setName((n) => transform(n.trim()).slice(0, NAME_MAX));
  const [caseTurn, setCaseTurn] = useState(0);
  const cycleCase = () => {
    const modes = [titleCase, (s: string) => s.toUpperCase(), (s: string) => s.toLowerCase()];
    chip(modes[caseTurn % modes.length]!);
    setCaseTurn((t) => t + 1);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!canDeploy || !stagedSelected) return;
    const trimmedSite = website.trim();
    void deploy.start({
      tweetId: tweet.id,
      name: trimmedName,
      ticker: effectiveTicker,
      pair: pairSymbol,
      imageId: stagedSelected.id,
      ...(trimmedSite ? { website: trimmedSite } : {}),
    });
  };

  /** Enter in the URL box adds the picture; it must not deploy. */
  const onUrlKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void addUrl();
    }
  };

  const record = deploy.deploy;
  const steps = record?.dryRun === false ? LIVE_STEPS : DRY_STEPS;
  const stepIndex = record ? steps.indexOf(record.step) : -1;
  const tickerBadge = !effectiveTicker ? null : checkFailed && !check ? (
    <span className="badge deploy__avail deploy__avail--checking">check failed</span>
  ) : checking || !check ? (
    <span className="badge deploy__avail deploy__avail--checking">checking…</span>
  ) : check.available ? (
    <span className="badge deploy__avail deploy__avail--ok">
      <CheckIcon /> FREE
    </span>
  ) : check.reason === "invalid" ? (
    <span className="badge deploy__avail deploy__avail--bad">letters only</span>
  ) : (
    <span className="badge deploy__avail deploy__avail--bad">TAKEN</span>
  );

  return (
    <Modal
      title="Token Deploy"
      className="deploy"
      onClose={onClose}
      intro={
        <p className="modal__intro deploy__post">
          <TweetAvatar tweet={writer} size="sm" />
          <span className="deploy__post-who">
            <b>{writer.authorName}</b> @{writer.authorHandle}
            {tweet.originalAuthor ? ` · reposted by @${tweet.authorHandle}` : ""}
          </span>
          <span className="deploy__post-text">{tweet.text || "(no text)"}</span>
        </p>
      }
    >
      <form className="deploy__form" onSubmit={submit}>
        <div className="deploy__wallet">
          {summary && (
            <span className="deploy__wallet-line mono" title={summary.wallet}>
              {shortAddress(summary.wallet)} · {formatEth(summary.ethBalanceWei, { fine: true })}
              {summary.ethBalanceUsd !== null ? ` (${formatUsd(summary.ethBalanceUsd)})` : ""}
            </span>
          )}
          <span className={`badge badge--mode badge--mode-${live ? "live" : "dry-run"}`}>
            {live ? "LIVE" : "Dry run"}
          </span>
        </div>

        <div className="deploy__grid">
          <label className="field">
            <span className="field__label deploy__label">
              <span>Name</span>
              <span className={`deploy__counter${trimmedName.length > NAME_MAX ? " deploy__counter--over" : ""}`}>
                {trimmedName.length}/{NAME_MAX}
              </span>
            </span>
            <input
              className="input"
              value={name}
              maxLength={NAME_MAX + 10}
              autoFocus
              placeholder="Pink Truck"
              onChange={(e) => setName(e.target.value)}
              disabled={busy || settled}
            />
          </label>
          <label className="field">
            <span className="field__label deploy__label">
              <span>Symbol</span>
              <span className="deploy__label-tools">
                {tickerBadge}
                <span className="deploy__counter">
                  {effectiveTicker.length}/{TICKER_MAX}
                </span>
                <label className="check" title="Derive the symbol from the name">
                  <input
                    type="checkbox"
                    checked={autoTicker}
                    onChange={(e) => {
                      setAutoTicker(e.target.checked);
                      if (e.target.checked) setTicker("");
                      else setTicker(effectiveTicker);
                    }}
                  />
                  Auto
                </label>
              </span>
            </span>
            <input
              className="input mono deploy__ticker"
              value={effectiveTicker}
              maxLength={TICKER_MAX}
              placeholder="PINK"
              onChange={(e) => {
                setAutoTicker(false);
                setTicker(e.target.value.toUpperCase().replace(/[^A-Z]/g, ""));
              }}
              disabled={busy || settled}
            />
          </label>
        </div>

        <div className="deploy__chips">
          {ideas ? (
            <select
              className="select deploy__candidates"
              value={ideas.candidates.some((c) => c.name === name) ? name : ""}
              onChange={(e) => applyCandidate(e.target.value)}
              aria-label="Suggested names"
              disabled={busy || settled}
            >
              <option value="">Suggestions…</option>
              {ideas.candidates.map((c) => (
                <option key={c.ticker} value={c.name}>
                  {c.name} · ${c.ticker}
                </option>
              ))}
            </select>
          ) : (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => void suggest()}
              disabled={ideasBusy || busy || settled}
              title="Ask the namer for three or four candidates (one Claude call, a few cents)"
            >
              {ideasBusy ? <span className="spinner spinner--light" aria-hidden="true" /> : <SparkleIcon />} Suggest
            </button>
          )}
          <button
            type="button"
            className="chip chip--link"
            onClick={() => chip((n) => `${n}ify`)}
            disabled={!trimmedName || busy}
          >
            ify
          </button>
          <button
            type="button"
            className="chip chip--link"
            onClick={() => chip((n) => `${n}ification`)}
            disabled={!trimmedName || busy}
          >
            ification
          </button>
          <button
            type="button"
            className="chip chip--link"
            onClick={() => chip((n) => `Justice For ${n}`)}
            disabled={!trimmedName || busy}
          >
            Justice For
          </button>
          <button
            type="button"
            className="chip chip--link"
            onClick={cycleCase}
            disabled={!trimmedName || busy}
            title="Title Case, UPPER, lower"
          >
            Aa
          </button>
          {check && !check.available && check.suggestions.length > 0 && (
            <span className="deploy__suggestions">
              free:
              {check.suggestions.map((s) => (
                <button
                  key={s}
                  type="button"
                  className="chip chip--link mono"
                  onClick={() => {
                    setAutoTicker(false);
                    setTicker(s);
                  }}
                >
                  ${s}
                </button>
              ))}
            </span>
          )}
        </div>
        {ideasError && (
          <p className="banner banner--warn" role="alert">
            <AlertIcon /> {ideasError}
          </p>
        )}
        {ideas && (
          <details className="deploy__prompt">
            <summary>
              What the namer was asked · {ideas.prompt.model}
              {ideas.pairOutcome !== "rule" ? ` · pair ${ideas.pairOutcome === "chosen" ? "chosen" : "fallback"}` : ""}
            </summary>
            <span className="deploy__prompt-title">System prompt</span>
            <pre className="deploy__prompt-block">{ideas.prompt.system}</pre>
            <span className="deploy__prompt-title">Message</span>
            <pre className="deploy__prompt-block">{ideas.prompt.user}</pre>
          </details>
        )}

        <div className="deploy__grid">
          <label className="field">
            <span className="field__label">Website</span>
            <input
              className="input"
              type="url"
              value={website}
              placeholder="https://example.com"
              onChange={(e) => setWebsite(e.target.value)}
              disabled={busy || settled}
            />
          </label>
          <div className="field">
            <span className="field__label deploy__label">
              <span>Post</span>
              <a className="deploy__view" href={tweet.url} target="_blank" rel="noopener noreferrer">
                View post <ExternalIcon />
              </a>
            </span>
            <span className="input deploy__readonly mono" title={tweet.url}>
              <PlatformIcon platform={tweet.platform} aria-hidden="true" role={undefined} />{" "}
              {tweet.url.replace(/^https?:\/\/(www\.)?/, "")}
            </span>
          </div>
        </div>

        <fieldset className="field">
          <legend className="field__label deploy__label">
            <span>Select image</span>
            {imageBusy && <span className="deploy__counter">working…</span>}
          </legend>
          <div className="deploy__images">
            {remote.map((p) => {
              const id = stagedByUrl[p.url];
              const on = id !== undefined && id === selected;
              return (
                <button
                  key={p.url}
                  type="button"
                  className={`deploy__thumb${on ? " deploy__thumb--selected" : ""}`}
                  onClick={() => void pickRemote(p)}
                  disabled={stagingUrl !== null || busy || settled}
                  title={`${SOURCE_TAG[p.source]} picture`}
                  aria-pressed={on}
                >
                  <img src={p.url} alt="" loading="lazy" />
                  <span className="deploy__thumb-tag">{SOURCE_TAG[p.source]}</span>
                  {stagingUrl === p.url && (
                    <span className="deploy__thumb-busy spinner spinner--light" aria-hidden="true" />
                  )}
                </button>
              );
            })}
            {staged
              .filter((s) => !Object.values(stagedByUrl).includes(s.id))
              .map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`deploy__thumb${s.id === selected ? " deploy__thumb--selected" : ""}`}
                  onClick={() => setSelected(s.id)}
                  disabled={busy || settled}
                  aria-pressed={s.id === selected}
                  title={
                    s.borrowed
                      ? `${s.borrowed.name} ($${s.borrowed.symbol}) on ${s.borrowed.chain} · ATH ${formatUsd(s.borrowed.athMarketCapUsd)} · ${formatCount(s.borrowed.holders)} holders`
                      : s.generated
                        ? `${s.generated.model}: ${s.generated.prompt}`
                        : `${SOURCE_TAG[s.source]} picture`
                  }
                >
                  <img src={s.url} alt="" />
                  <span className="deploy__thumb-tag">{SOURCE_TAG[s.source]}</span>
                </button>
              ))}
            <button
              type="button"
              className="deploy__thumb deploy__thumb--add"
              onClick={() => fileInput.current?.click()}
              disabled={imageBusy !== null || busy || settled}
              title="Upload a picture"
              aria-label="Upload a picture"
            >
              +
            </button>
          </div>
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => void upload(e.target.files?.[0])}
          />
          {canGenerate && (
            <label className="field deploy__scene">
              <span className="field__label deploy__label">
                <span>Scene for Generate</span>
                <span className="deploy__counter">
                  {sceneEdit === null
                    ? candidate
                      ? "from the suggestion"
                      : trimmedName
                        ? "from the name"
                        : "from the post"
                    : "edited"}
                  {sceneEdit !== null && (
                    <>
                      {" · "}
                      <button type="button" className="link-btn" onClick={() => setSceneEdit(null)}>
                        reset
                      </button>
                    </>
                  )}
                </span>
              </span>
              <textarea
                className="textarea"
                rows={2}
                value={scene}
                maxLength={600}
                placeholder="What the image model should draw"
                onChange={(e) => setSceneEdit(e.target.value)}
                disabled={imageBusy !== null || busy || settled}
              />
            </label>
          )}
          <div className="deploy__image-actions">
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => fileInput.current?.click()}
              disabled={imageBusy !== null || busy || settled}
            >
              <UploadIcon /> Upload
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => setUrlOpen((o) => !o)}
              disabled={imageBusy !== null || busy || settled}
              aria-expanded={urlOpen}
            >
              <LinkIcon /> URL
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => void generate()}
              disabled={!canGenerate || imageBusy !== null || busy || settled || !pairSymbol || !scene.trim()}
              title={
                canGenerate
                  ? "Draw a picture with the image model from the scene above (one call, a few cents)"
                  : "OPENAI_API_KEY is not set in this dashboard's environment"
              }
            >
              {imageBusy === "generate" ? (
                <span className="spinner spinner--light" aria-hidden="true" />
              ) : (
                <SparkleIcon />
              )}{" "}
              Generate
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => void findLogos()}
              disabled={!trimmedName || !effectiveTicker || imageBusy !== null || busy || settled}
              title="Borrow the logos of proven gmgn.ai coins named like this one"
            >
              {imageBusy === "logos" ? <span className="spinner spinner--light" aria-hidden="true" /> : <SearchIcon />}{" "}
              Find logos
            </button>
          </div>
          {urlOpen && (
            <div className="deploy__url">
              <input
                className="input"
                type="url"
                value={urlText}
                placeholder="https://…/picture.png"
                onChange={(e) => setUrlText(e.target.value)}
                onKeyDown={onUrlKey}
                autoFocus
              />
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => void addUrl()}
                disabled={!urlText.trim() || imageBusy !== null}
              >
                {imageBusy === "url" ? <span className="spinner spinner--light" aria-hidden="true" /> : "Add"}
              </button>
            </div>
          )}
          {imageError && (
            <p className="banner banner--warn" role="alert">
              <AlertIcon /> {imageError}
            </p>
          )}
          {stagedSelected?.generated && (
            <details className="deploy__prompt">
              <summary>Prompt this picture was drawn from · {stagedSelected.generated.model}</summary>
              <pre className="deploy__prompt-block">{stagedSelected.generated.prompt}</pre>
            </details>
          )}
        </fieldset>

        <label className="field">
          <span className="field__label">Pair</span>
          <select
            className="select"
            value={pairSymbol}
            onChange={(e) => choosePair(e.target.value)}
            disabled={busy || settled || available.length === 0}
          >
            {available.length === 0 && <option value="">{pairs ? "No pair available" : "Loading pairs…"}</option>}
            {available.map((p) => (
              <option key={p.symbol} value={p.symbol}>
                {p.name} · {p.symbol}
              </option>
            ))}
          </select>
        </label>

        {(!live || botLive) && !settled && (
          <div className="deploy__warnings">
            {!live && (
              <p className="banner banner--warn">
                <AlertIcon /> LIVE=false in this dashboard&apos;s environment: this will be a dry run, everything but
                the transaction.
              </p>
            )}
            {botLive && live && (
              <p className="banner banner--warn">
                <AlertIcon /> A live bot shares this wallet: a launch of its own in the same moment makes this one fail,
                and long.xyz allows one launch preparation a minute per account.
              </p>
            )}
          </div>
        )}

        {record && (
          <ol className="deploy__steps" aria-label="Progress">
            {steps.map((s, i) => {
              const state =
                record.status === "failed" && i === stepIndex + 1
                  ? "failed"
                  : i <= stepIndex || record.status === "confirmed"
                    ? "done"
                    : i === stepIndex + 1 && record.status === "pending"
                      ? "active"
                      : "todo";
              return (
                <li key={s} className={`deploy__step deploy__step--${state}`}>
                  {state === "active" ? (
                    <span className="spinner spinner--light" aria-hidden="true" />
                  ) : state === "done" ? (
                    <CheckIcon />
                  ) : state === "failed" ? (
                    <AlertIcon />
                  ) : (
                    <span className="deploy__step-dot" aria-hidden="true" />
                  )}
                  {STEP_COPY[s]}
                </li>
              );
            })}
          </ol>
        )}
        {deploy.error && (
          <p className="banner banner--error" role="alert">
            <AlertIcon /> {deploy.error}
          </p>
        )}
        {record?.status === "confirmed" && (
          <div className="deploy__result">
            <p>
              <b>
                {record.name} (${record.ticker})
              </b>{" "}
              {record.dryRun ? "was prepared as a dry run; nothing was sent." : "is live."}
            </p>
            {record.tokenAddress && (
              <p className="mono">
                <a
                  href={`https://app.long.xyz/tokens/${record.tokenAddress}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {record.tokenAddress} <ExternalIcon />
                </a>
              </p>
            )}
            {record.txHash && (
              <p>
                <a
                  className="claim__tx"
                  href={`${explorerBase}/tx/${record.txHash}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  view tx
                </a>
              </p>
            )}
          </div>
        )}

        <footer className="deploy__foot">
          <span className="deploy__foot-hint muted">
            {settled ? "" : canDeploy ? "Enter deploys." : "Name, a free symbol, a picture and a pair are needed."}
          </span>
          {settled ? (
            <button type="button" className="btn btn--primary" onClick={onClose}>
              Close
            </button>
          ) : (
            <button type="submit" className="btn btn--primary" disabled={!canDeploy}>
              {busy ? <span className="spinner" aria-hidden="true" /> : <LaunchIcon />}
              {live ? "Deploy (Enter)" : "Dry run (Enter)"}
            </button>
          )}
        </footer>
      </form>
    </Modal>
  );
}
