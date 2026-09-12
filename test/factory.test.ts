import { describe, expect, it } from "vitest";
import { normalizeTicker, pickTicker, tickerCandidates, type TickerReader } from "../src/long/factory.js";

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

describe("pickTicker", () => {
  const reader = (taken: string[]): TickerReader => ({
    availability: (tickers) => Promise.resolve(new Map(tickers.map((t) => [t, !taken.includes(t)]))),
  });
  it("takes the first available candidate", async () => {
    const r = await pickTicker(reader(["PINK", "TRUCK"]), "PINK", ["TRUCK", "CYBER", "ROSE"]);
    expect(r.ticker).toBe("CYBER");
  });
  it("throws when everything is taken", async () => {
    const all = tickerCandidates("PINK", ["A", "B", "C"]);
    await expect(pickTicker(reader(all), "PINK", ["A", "B", "C"])).rejects.toThrow(/all ticker candidates/);
  });
});
