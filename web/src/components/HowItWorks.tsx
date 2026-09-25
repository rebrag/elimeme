import { NAME_VERSIONS, TICKER_VERSIONS, versionOf } from "../../../src/config/decisions.js";
import { formatCost, imageCost, namingCost, visionCost } from "../../../src/config/pricing.js";
import type { BotMode, InstanceView, RulesView, SettingsView } from "../../../src/dashboard/types.js";

interface Props {
  settings: SettingsView | null;
  rules: RulesView | null;
  here: InstanceView | null;
}

const IMAGE_CHAIN: Record<string, string> = {
  cached:
    "the tweet's own photo if Claude says it shows an animal, else the pre-generated picture for the rule's keyword, else a quick generation for the idea's keyword, else the rule's fallback file",
  generate:
    "the tweet's (or parent post's) picture redrawn as a logo, else a fresh picture of the scene Claude described, else the cached keyword picture, else the fallback file",
  tweet:
    "the tweet's own picture as posted; without one, the cached keyword picture, a quick generation, then the fallback file",
  reuse: "the logo of the best-selling existing coin with the same name on gmgn.ai",
};

/** The launch pipeline in words, with the numbers that are in force right now filled in. */
export function HowItWorks({ settings, rules, here }: Props) {
  if (!settings) return <p className="muted">Loading…</p>;
  const s = settings.settings;
  const mode: BotMode = here ? here.effectiveMode : s.mode === "live" && !settings.env.live ? "dry-run" : s.mode;
  const list = rules?.rules ?? [];
  const accounts = list.filter((r) => r.type === "account").length;
  const keywords = list.length - accounts;
  const pairs = [...new Set(list.map((r) => r.pair))];
  const d = rules?.defaults ?? {};
  const modes = { cached: 0, generate: 0, tweet: 0, reuse: 0 };
  for (const r of list) modes[r.image ?? "cached"] += 1;
  const override = s.imageSource !== "rules";
  const ticker = versionOf(TICKER_VERSIONS, s.tickerSource);
  const name = versionOf(NAME_VERSIONS, s.nameSource);
  const naming = namingCost(s.claudeModel, s.tickerSource, s.pairSource);
  const vision = visionCost(s.claudeModel);
  const perImage = imageCost(s.imageModel);
  const missCopy =
    s.reuseMissPolicy === "skip"
      ? "nothing qualifies, the launch is skipped and the tweet is not launched later"
      : `nothing qualifies, it falls back like a cached rule (${IMAGE_CHAIN["cached"]})`;

  return (
    <ol className="explainer">
      <li>
        <b>Trigger.</b> A post arrives on the j7tracker feed. The first of your rules that matches wins
        {rules ? ` (${list.length} rules: ${accounts} by account, ${keywords} by keyword pattern)` : ""}. Replies,
        quotes and retweets only count for rules that opt in; a rule can also require an image, a meme (one Claude
        vision call, ≈ {formatCost(vision)}, spent on every matching tweet whether or not it launches), or a minimum
        number of words.
      </li>
      <li>
        <b>Limits.</b> One coin per author every {d.cooldownMinutes ?? 10} min and per rule every{" "}
        {d.ruleCooldownMinutes ?? 30} min unless the rule says otherwise
        {d.maxPerHour || d.maxPerDay
          ? `, and at most ${[d.maxPerHour && `${d.maxPerHour} an hour`, d.maxPerDay && `${d.maxPerDay} a day`].filter(Boolean).join(" and ")} overall`
          : ""}
        . Failed and dry-run launches do not count toward the caps.
      </li>
      <li>
        <b>Context.</b> For a reply or quote the parent post's text and pictures are fetched (about a second, best
        effort), so the coin is about the exchange rather than the word "Yes".
      </li>
      <li>
        <b>Name and ticker.</b> Claude (<span className="mono">{s.claudeModel}</span>, ≈ {formatCost(naming)} in
        Anthropic credits per call) reads the post with its paired stock and proposes 3 or 4 complete candidates, best
        first, each a ticker, a name of at most 40 characters and a logo scene that belong together, plus a visual
        keyword. Ticker version <b>{ticker.title}</b> (since {ticker.since}): {ticker.summary} Name version{" "}
        <b>{name.title}</b> (since {name.since}): {name.summary} The rule's keyword is a naming hint except in generate
        mode and when Claude picks the pair. Both versions are chosen in Settings, under "How each coin is decided".
      </li>
      <li>
        <b>Ticker on chain.</b> One multicall checks every candidate's ticker, then each with X, XX, XXX, IO, AI or COIN
        appended, 1 to 15 letters. The first free one wins together with its candidate's name and scene, except on a
        reuse launch, where the free candidate whose proven coin lends the logo is taken instead so the picture, the
        name and the ticker agree. Tickers stay reserved for 24 hours after a launch.
      </li>
      <li>
        <b>Pair.</b>{" "}
        {s.pairSource === "namer" ? (
          <>
            Claude picks the company or asset the post is about from every available pair, and the rule's pair is the
            fallback when nothing fits{pairs.length > 0 ? ` (fallbacks in use: ${pairs.join(", ")})` : ""}. On a picked
            pair the rule's cached keyword picture is skipped in favour of the idea's own keyword.
          </>
        ) : (
          <>
            The rule names the Robinhood stock token the coin trades against
            {pairs.length > 0 ? `; in use: ${pairs.join(", ")}` : ""}.
          </>
        )}
      </li>
      <li>
        <b>Image.</b>{" "}
        {override ? (
          <>
            Every rule uses <b>{s.imageSource}</b>: {IMAGE_CHAIN[s.imageSource]}.
          </>
        ) : (
          <>
            Each rule's own mode ({modes.cached} cached, {modes.generate} generate, {modes.tweet} tweet, {modes.reuse}{" "}
            reuse).
          </>
        )}
        {(override ? s.imageSource === "reuse" : modes.reuse > 0) && (
          <>
            {" "}
            The gmgn.ai search looks up the ticker's word, the name run together and the alternates; a coin whose name
            matches ranks first, then a coin whose symbol is a free ticker candidate (the launch then uses that ticker),
            the highest all-time-high market cap winning, and it must have reached ${s.reuseMinAthMcap.toLocaleString()}{" "}
            to count. Search and download share {s.reuseImageTimeoutMs.toLocaleString()} ms. When {missCopy}.
          </>
        )}
        {(override ? s.imageSource === "generate" : modes.generate > 0) && (
          <>
            {" "}
            Generation uses <span className="mono">{s.imageModel}</span> (≈ {formatCost(perImage)} in OpenAI credits per
            picture) with {Math.round(s.generateImageTimeoutMs / 1000)}s per tweet
            {settings.env.canGenerate ? "" : "; OPENAI_API_KEY is not set, so it would fail"}.
          </>
        )}
        {!override && modes.cached > 0 && (
          <>
            {" "}
            A cached rule without a picture may generate one (≈ {formatCost(perImage)}) within{" "}
            {Math.round(s.liveImageTimeoutMs / 1000)}s, and a cached-mode tweet that carries a picture costs one Claude
            check (≈ {formatCost(vision)}) to see whether it shows an animal.
          </>
        )}
        {override && s.imageSource === "reuse" && <> The gmgn.ai search itself is free.</>}
      </li>
      <li>
        <b>Upload and prepare.</b> The image and the metadata (name, the rule's description template, the tweet link) go
        to IPFS through long.xyz, which then prepares the launch calldata with the hot wallet as fee receiver.
      </li>
      <li>
        <b>Send.</b>{" "}
        {mode === "live"
          ? "The hot wallet signs and broadcasts the launch and waits for two confirmations. Fees from every swap accrue to it."
          : mode === "dry-run"
            ? "Dry run: the prepared payload is logged and nothing is sent."
            : "Paused: matches are logged and ignored; nothing is prepared or sent."}
      </li>
    </ol>
  );
}
