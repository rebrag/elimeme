import { describe, expect, it } from "vitest";
import {
  DECISION_AXES,
  DECISION_DEFAULTS,
  IMAGE_SOURCES,
  IMAGE_VERSIONS,
  NAME_SOURCES,
  NAME_VERSIONS,
  PAIR_SOURCES,
  PAIR_VERSIONS,
  TICKER_SOURCES,
  TICKER_VERSIONS,
  versionOf,
} from "../src/config/decisions.js";

const LISTS = [
  ["pair", PAIR_SOURCES, PAIR_VERSIONS],
  ["ticker", TICKER_SOURCES, TICKER_VERSIONS],
  ["name", NAME_SOURCES, NAME_VERSIONS],
  ["image", IMAGE_SOURCES, IMAGE_VERSIONS],
] as const;

describe("decision catalogue", () => {
  it.each(LISTS)(
    "lists every %s id once, in the settings enum's order, with a date and a commit",
    (_axis, ids, list) => {
      expect(list.map((v) => v.id)).toEqual([...ids]);
      for (const v of list) {
        expect(v.since).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(v.commit).toMatch(/^[0-9a-f]{7}$/);
        expect(v.title.length).toBeGreaterThan(0);
        expect(v.summary.length).toBeGreaterThan(0);
      }
    },
  );

  it("defaults to versions that exist", () => {
    expect(versionOf(PAIR_VERSIONS, DECISION_DEFAULTS.pair).id).toBe("rule");
    expect(versionOf(TICKER_VERSIONS, DECISION_DEFAULTS.ticker).id).toBe("punchline");
    expect(versionOf(NAME_VERSIONS, DECISION_DEFAULTS.name).id).toBe("around-ticker");
  });

  it("orders the settings block pair, ticker, name, image", () => {
    expect(DECISION_AXES.map((a) => a.key)).toEqual(["pairSource", "tickerSource", "nameSource", "imageSource"]);
  });

  it("refuses an unknown id", () => {
    expect(() => versionOf(TICKER_VERSIONS, "judge" as never)).toThrow(/unknown decision version/);
  });
});
