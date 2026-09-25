import { describe, expect, it } from "vitest";
import { coinIdeaPrompt, resolveChosenPair, tidyIdea, type Pairing } from "../src/brain/claude.js";
import { composeSystem, NAME_SECTIONS, pairSection, TICKER_SECTIONS } from "../src/brain/namer-prompts.js";
import { NAME_SOURCES, TICKER_SOURCES } from "../src/config/decisions.js";
import type { Pair } from "../src/config/pairs.js";
import type { TweetEvent } from "../src/feed/types.js";

const tsla: Pair = {
  symbol: "TSLA",
  name: "Tesla",
  kind: "stock",
  address: "0x322F0929c4625eD5bAd873c95208D54E1c003b2d",
  decimals: 18,
};
const openai: Pair = {
  symbol: "OPENAIx1L",
  name: "OpenAI",
  kind: "token",
  address: "0x1111111111111111111111111111111111111111",
  decimals: 18,
};
const fixed: Pairing = { mode: "fixed", pair: tsla };
const namer: Pairing = { mode: "namer", choices: [tsla, openai], fallback: tsla };

const tweet: TweetEvent = {
  id: "1",
  url: "https://x.com/elonmusk/status/1",
  authorHandle: "elonmusk",
  authorName: "Elon Musk",
  text: "Cybertruck now comes in pink",
  mediaUrls: [],
  kind: "original",
  createdAt: new Date(0),
  receivedAt: new Date(0),
  raw: null,
};

describe("namer prompt versions", () => {
  // A released version is never edited: a changed snapshot means a new id is due, not a `vitest -u`.
  it.each(TICKER_SOURCES)("keeps the %s ticker section as released", (ticker) => {
    expect(TICKER_SECTIONS[ticker]).toMatchSnapshot();
  });
  it.each(NAME_SOURCES)("keeps the %s name section as released", (name) => {
    expect(NAME_SECTIONS[name]).toMatchSnapshot();
  });
  it("composes one cached block from intro, ticker, name and tail, and adds the pair list for the namer", () => {
    const blocks = composeSystem({ ticker: "punchline", name: "around-ticker" }, fixed);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.cache_control).toEqual({ type: "ephemeral" });
    expect(blocks[0]?.text).toMatchSnapshot();
    const withPairs = composeSystem({ ticker: "company", name: "spelled-joke" }, namer);
    expect(withPairs).toHaveLength(2);
    expect(withPairs[0]?.text).toContain(TICKER_SECTIONS.company);
    expect(withPairs[1]?.text).toBe(pairSection([tsla, openai]));
    expect(withPairs[1]?.text).toContain("- OPENAIx1L: OpenAI");
    expect(withPairs[1]?.cache_control).toEqual({ type: "ephemeral" });
  });
  it("orders every combination the same way", () => {
    for (const ticker of TICKER_SOURCES) {
      for (const name of NAME_SOURCES) {
        const text = composeSystem({ ticker, name }, fixed)[0]!.text;
        const t = text.indexOf(TICKER_SECTIONS[ticker]);
        const n = text.indexOf(NAME_SECTIONS[name]);
        expect(t).toBeGreaterThan(0);
        expect(n).toBeGreaterThan(t);
        expect(text).toContain("candidates");
        expect(text.endsWith("Output only the structured object.")).toBe(true);
      }
    }
  });
  it("revives the company pun without the judge's gate, scores or dossiers", () => {
    const text = composeSystem({ ticker: "company", name: "spelled-joke" }, fixed)[0]!.text;
    for (const word of ["score", "hook", "launch: ", "refuse", "dossier", "Gate 1"]) expect(text).not.toContain(word);
    expect(text).toContain("$CATGPT");
  });
});

describe("coinIdeaPrompt", () => {
  it("names the fixed pair, or asks for a pick with the fallback named", () => {
    expect(coinIdeaPrompt(tweet, fixed)).toContain("Paired stock: TSLA (Tesla).");
    const ask = coinIdeaPrompt(tweet, namer, "cybertruck");
    expect(ask).toContain('answer "none" and the coin pairs with the rule\'s pair, TSLA (Tesla).');
    expect(ask).not.toContain("Paired stock");
    expect(ask).toContain("Rule theme hint: cybertruck.");
  });
});

describe("resolveChosenPair", () => {
  it("takes an offered symbol however it is written, and falls back on none or an unknown one", () => {
    expect(resolveChosenPair("$openaix1l", [tsla, openai], tsla)).toEqual({ pair: openai, pairOutcome: "chosen" });
    expect(resolveChosenPair("none", [tsla, openai], tsla)).toEqual({ pair: tsla, pairOutcome: "fallback" });
    expect(resolveChosenPair("", [tsla, openai], tsla)).toEqual({ pair: tsla, pairOutcome: "fallback" });
    expect(resolveChosenPair("NVDA", [tsla, openai], tsla)).toEqual({ pair: tsla, pairOutcome: "fallback" });
  });
});

describe("tidyIdea", () => {
  const scene = "A pink truck";
  it("normalises tickers, drops unusable and repeated ones, clamps names and keeps at most four", () => {
    const idea = tidyIdea({
      keyword: " pink truck ",
      candidates: [
        { ticker: "pink!", name: " Pink Cybertruck ", imagePrompt: scene },
        { ticker: "123", name: "Numbers", imagePrompt: scene },
        { ticker: "PINK", name: "Pink Again", imagePrompt: scene },
        { ticker: "TRUCK", name: "x".repeat(60), imagePrompt: scene },
        { ticker: "CYBER", name: "", imagePrompt: scene },
        { ticker: "ROSE", name: "Rose Truck", imagePrompt: scene },
        { ticker: "ERA", name: "Pink Era", imagePrompt: scene },
        { ticker: "FIVE", name: "Fifth", imagePrompt: scene },
      ],
    });
    expect(idea.keyword).toBe("pink truck");
    expect(idea.candidates.map((c) => c.ticker)).toEqual(["PINK", "TRUCK", "ROSE", "ERA"]);
    expect(idea.candidates[0]?.name).toBe("Pink Cybertruck");
    expect(idea.candidates[1]?.name).toHaveLength(40);
  });
  it("throws when no candidate is usable", () => {
    expect(() => tidyIdea({ keyword: "k", candidates: [{ ticker: "1", name: "One", imagePrompt: "s" }] })).toThrow(
      /no usable candidates/,
    );
  });
});
