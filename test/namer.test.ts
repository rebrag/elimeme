import { describe, expect, it } from "vitest";
import { autoPairSection, coinIdeaPrompt, resolveChosenPair } from "../src/brain/claude.js";
import type { Pair } from "../src/config/pairs.js";
import type { TweetEvent } from "../src/feed/types.js";

const tsla: Pair = {
  symbol: "TSLA",
  name: "Tesla",
  kind: "stock",
  address: "0x322F0929c4625eD5bAd873c95208D54E1c003b2d",
  decimals: 18,
};
const gld: Pair = { symbol: "GLD", name: "SPDR Gold Shares", kind: "etf", address: tsla.address, decimals: 18 };
const ai: Pair = { symbol: "AI", name: "ArtificialINU", kind: "token", address: tsla.address, decimals: 18 };
const choices = [tsla, gld, ai];

const now = new Date();
const tweet: TweetEvent = {
  id: "1",
  url: "https://x.com/vitalikbuterin/status/1",
  authorHandle: "vitalikbuterin",
  authorName: "vitalik.eth",
  text: "gold is just bitcoin for boomers",
  mediaUrls: [],
  kind: "original",
  createdAt: now,
  receivedAt: now,
  raw: null,
};

describe("coin idea prompt", () => {
  it("names the rule's pair and its dossier when the pair is fixed", () => {
    const prompt = coinIdeaPrompt(tweet, { mode: "fixed", pair: tsla }, "cybertruck");
    expect(prompt).toContain("Paired stock: TSLA (Tesla).");
    expect(prompt).toContain("Dossier: Tesla.");
    expect(prompt).toContain("Rule theme hint: cybertruck.");
  });

  it("asks for a pick and names the fallback when the rule leaves the pair open", () => {
    const prompt = coinIdeaPrompt(tweet, { mode: "auto", choices, fallback: ai });
    expect(prompt).toContain('answer "none" and the coin pairs with AI (ArtificialINU), a memecoin');
    expect(prompt).not.toContain("Paired stock");
    expect(prompt).not.toContain("Rule theme hint");
  });

  it("lists every offered pair and the dossiers that exist in the cached section", () => {
    const section = autoPairSection(choices);
    expect(section).toContain("- TSLA: Tesla\n- GLD: SPDR Gold Shares\n- AI: ArtificialINU");
    expect(section).toContain("TSLA: Tesla. Logo:");
    expect(section).not.toContain("GLD: SPDR Gold Shares. ");
    // Byte-identical across calls, or the prompt cache would miss.
    expect(autoPairSection([...choices])).toBe(section);
  });
});

describe("resolveChosenPair", () => {
  it("takes an offered symbol however it is written, and falls back on none, blank or a stranger", () => {
    expect(resolveChosenPair("GLD", choices, ai)).toEqual({ pair: gld, pairSource: "chosen" });
    expect(resolveChosenPair(" $tsla ", choices, ai)).toEqual({ pair: tsla, pairSource: "chosen" });
    expect(resolveChosenPair("none", choices, ai)).toEqual({ pair: ai, pairSource: "fallback" });
    expect(resolveChosenPair("", choices, ai)).toEqual({ pair: ai, pairSource: "fallback" });
    expect(resolveChosenPair("BTC", choices, ai)).toEqual({ pair: ai, pairSource: "fallback" });
  });
});
