import { describe, expect, it } from "vitest";
import { freeTickers, normalizeTicker, tickerCandidates, type TickerReader } from "../src/long/factory.js";

describe("normalizeTicker", () => {
  it("upper-cases and strips non-letters", () => {
    expect(normalizeTicker(" cyber-truck1 ")).toBe("CYBERTRUCK");
    expect(normalizeTicker("123")).toBeUndefined();
    expect(normalizeTicker("ABCDEFGHIJKLMNOP")).toBeUndefined();
  });
});

describe("tickerCandidates", () => {
  it("orders primary, alternates, then suffixed variants without duplicates", () => {
    const c = tickerCandidates("PINK", ["TRUCK", "pink", "CYBER"]);
    expect(c.slice(0, 3)).toEqual(["PINK", "TRUCK", "CYBER"]);
    expect(c).toContain("PINKX");
    expect(new Set(c).size).toBe(c.length);
  });
});

describe("freeTickers", () => {
  const reader = (taken: string[]): TickerReader => ({
    availability: (tickers) => Promise.resolve(new Map(tickers.map((t) => [t, !taken.includes(t)]))),
  });
  it("lists every candidate and the free ones in preference order", async () => {
    const r = await freeTickers(reader(["PINK", "TRUCK", "PINKXX"]), "PINK", ["TRUCK", "CYBER", "ROSE"]);
    expect(r.candidates).toEqual(tickerCandidates("PINK", ["TRUCK", "CYBER", "ROSE"]));
    expect(r.free).toEqual(["CYBER", "ROSE", "PINKX", "PINKXXX", "PINKIO", "PINKAI", "PINKCOIN"]);
  });
  it("throws when everything is taken", async () => {
    const all = tickerCandidates("PINK", ["A", "B", "C"]);
    await expect(freeTickers(reader(all), "PINK", ["A", "B", "C"])).rejects.toThrow(/all ticker candidates/);
  });
  it("throws when nothing is a valid ticker", async () => {
    await expect(freeTickers(reader([]), "123", ["4"])).rejects.toThrow(/no valid ticker candidates/);
  });
});
