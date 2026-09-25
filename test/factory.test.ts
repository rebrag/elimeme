import { describe, expect, it } from "vitest";
import {
  candidateIndex,
  freeTickers,
  normalizeTicker,
  tickerCandidates,
  type TickerReader,
} from "../src/long/factory.js";

describe("normalizeTicker", () => {
  it("upper-cases and strips non-letters", () => {
    expect(normalizeTicker(" cyber-truck1 ")).toBe("CYBERTRUCK");
    expect(normalizeTicker("123")).toBeUndefined();
    expect(normalizeTicker("ABCDEFGHIJKLMNOP")).toBeUndefined();
  });
});

describe("tickerCandidates", () => {
  it("orders every candidate, then each one's suffixed variants, without duplicates", () => {
    const c = tickerCandidates(["PINK", "TRUCK", "pink", "CYBER"]);
    expect(c.slice(0, 3)).toEqual(["PINK", "TRUCK", "CYBER"]);
    expect(c.slice(3, 9)).toEqual(["PINKX", "PINKXX", "PINKXXX", "PINKIO", "PINKAI", "PINKCOIN"]);
    expect(c).toContain("TRUCKX");
    expect(c).toContain("CYBERCOIN");
    expect(new Set(c).size).toBe(c.length);
    expect(c).toHaveLength(21);
  });
  it("caps suffixed variants at the chain's length limit", () => {
    expect(tickerCandidates(["ABCDEFGHIJKLMN"])).toContain("ABCDEFGHIJKLMNX");
    expect(tickerCandidates(["ABCDEFGHIJKLMN"]).every((t) => t.length <= 15)).toBe(true);
  });
});

describe("candidateIndex", () => {
  const tickers = ["PINK", "TRUCK", "PINKX"];
  it("finds the exact candidate first", () => {
    expect(candidateIndex("TRUCK", tickers)).toBe(1);
    expect(candidateIndex("PINKX", tickers)).toBe(2);
  });
  it("maps a suffixed variant to its candidate, the longest base winning", () => {
    expect(candidateIndex("TRUCKIO", tickers)).toBe(1);
    expect(candidateIndex("PINKXX", tickers)).toBe(2);
    expect(candidateIndex("PINKCOIN", tickers)).toBe(0);
  });
  it("falls back to the first candidate for a ticker from outside the list", () => {
    expect(candidateIndex("OTHER", tickers)).toBe(0);
    expect(candidateIndex("PINKY", tickers)).toBe(0);
  });
});

describe("freeTickers", () => {
  const reader = (taken: string[]): TickerReader => ({
    availability: (tickers) => Promise.resolve(new Map(tickers.map((t) => [t, !taken.includes(t)]))),
  });
  it("lists every candidate and the free ones in preference order", async () => {
    const r = await freeTickers(reader(["PINK", "TRUCK", "PINKXX"]), ["PINK", "TRUCK", "CYBER", "ROSE"]);
    expect(r.candidates).toEqual(tickerCandidates(["PINK", "TRUCK", "CYBER", "ROSE"]));
    expect(r.free.slice(0, 7)).toEqual(["CYBER", "ROSE", "PINKX", "PINKXXX", "PINKIO", "PINKAI", "PINKCOIN"]);
  });
  it("throws when everything is taken", async () => {
    const all = tickerCandidates(["PINK", "A", "B", "C"]);
    await expect(freeTickers(reader(all), ["PINK", "A", "B", "C"])).rejects.toThrow(/all ticker candidates/);
  });
  it("throws when nothing is a valid ticker", async () => {
    await expect(freeTickers(reader([]), ["123", "4"])).rejects.toThrow(/no valid ticker candidates/);
  });
});
