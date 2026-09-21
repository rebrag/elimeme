import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadPairs } from "../src/config/pairs.js";
import {
  applyRulesEdit,
  etagOf,
  inspectRules,
  readRulesFile,
  RulesError,
  saveRulesText,
  validateRulesText,
} from "../src/dashboard/rules-edit.js";
import type { RawRule } from "../src/dashboard/types.js";

const pairs = await loadPairs();
const shipped = await readFile(new URL("../rules.yaml", import.meta.url), "utf8");

function rulesOf(text: string) {
  return inspectRules(text, pairs).rules.map((r, index) => ({ ...r, index }));
}

describe("rules editing", () => {
  it("inspects the shipped file: defaults, every rule, and a clean resolution", () => {
    const view = inspectRules(shipped, pairs);
    // The caps are tuned from the dashboard, so the test checks their shape rather than the values of the day.
    expect(view.defaults?.maxPerHour).toBeGreaterThan(0);
    expect(view.defaults?.maxPerDay).toBeGreaterThanOrEqual(view.defaults?.maxPerHour ?? 0);
    expect(view.rules.length).toBeGreaterThan(20);
    // The rules are edited from the dashboard too (pairs included), so the test looks for a fixture rule rather
    // than a position or a pair of the day.
    const nate = view.rules.find((r) => r.type === "account" && r.handle === "natan_benish");
    expect(nate).toBeDefined();
    // His audience buys on the name, so the judge is switched off for him and the file says so.
    expect(nate?.minScore).toBe(0);
    expect(view.resolved).toMatchObject({ ok: true });
    if (view.resolved.ok) expect(view.resolved.ids).toContain(`account:natan_benish:${nate?.pair}`);
  });

  it("changes one value on a flow rule and leaves everything else byte for byte", () => {
    const rules = rulesOf(shipped);
    const tesla = rules.find((r) => r.handle === "tesla");
    expect(tesla).toBeDefined();
    const edited = rules.map((r) => (r.handle === "tesla" ? { ...r, cooldownMinutes: 3 } : r));
    const out = applyRulesEdit(shipped, { defaults: inspectRules(shipped, pairs).defaults, rules: edited });
    // Whatever line ending the checkout uses is kept, so the comparison is line by line on the original's ending.
    const eol = shipped.includes("\r\n") ? "\r\n" : "\n";
    const before = shipped.split(eol);
    const after = out.split(eol);
    expect(after.length).toBe(before.length);
    const changed = after.filter((line, i) => line !== before[i]);
    // The tesla rule is a one-liner; the edit appends the new key inside its braces and touches nothing else.
    const original = before.find((line) => line.startsWith("  - { type: account, handle: tesla,"));
    expect(original).toMatch(/ }$/);
    expect(changed).toEqual([original!.replace(/ }$/, ", cooldownMinutes: 3 }")]);
    expect(out.includes("\r\n")).toBe(eol === "\r\n");
    expect(out).toContain("# ---- Other direct accounts ----");
    expect(out.startsWith("# Watch rules. First match wins")).toBe(true);
  });

  it("deletes a key, edits a block rule, and keeps its comment", () => {
    const rules = rulesOf(shipped);
    const edited = rules.map((r) => {
      if (r.handle !== "natan_benish") return r;
      const rest = { ...r };
      delete rest.minScore;
      return { ...rest, image: "reuse" as const, cooldownMinutes: 5 };
    });
    const out = applyRulesEdit(shipped, { defaults: null, rules: edited }).replace(/\r\n/g, "\n");
    expect(out).not.toContain("minScore: 0");
    expect(out).toContain("    image: reuse\n    cooldownMinutes: 5\n");
    expect(out).toContain("# Nate (LONG): posts, replies, and quotes");
    expect(out).not.toContain("defaults:");
    // Dropping the defaults took `fallbackPair` with them, which the shipped auto rules need: the file says why.
    expect(inspectRules(out, pairs).resolved).toMatchObject({ ok: false, error: /pair "auto" needs a fallbackPair/ });
    const kept = applyRulesEdit(shipped, { defaults: { fallbackPair: "AI" }, rules: edited });
    expect(inspectRules(kept, pairs).resolved).toMatchObject({ ok: true });
  });

  it("adds a rule as a one-liner, reorders, and drops what is missing", () => {
    const rules = rulesOf(shipped);
    const fresh: RawRule & { index: null } = {
      index: null,
      type: "account",
      handle: "newguy",
      pair: "NVDA",
      keyword: "chips",
    };
    const kept = rules.filter((r) => r.handle === "tesla" || r.handle === "nvidia");
    const out = applyRulesEdit(shipped, { defaults: null, rules: [fresh, kept[1]!, kept[0]!] }).replace(/\r\n/g, "\n");
    const view = inspectRules(out, pairs);
    expect(view.rules.map((r) => r.handle)).toEqual(["newguy", "nvidia", "tesla"]);
    expect(out).toContain("  - { type: account, handle: newguy, pair: NVDA, keyword: chips }\n");
    expect(out).not.toContain("natan_benish");
  });

  it("writes a long new rule as a block and defaults when the file had none", () => {
    const text = "rules:\n  - { type: account, handle: a, pair: TSLA }\n";
    const out = applyRulesEdit(text, {
      defaults: { maxPerHour: 3, description: "Made for @{handle}" },
      rules: [
        { index: 0, type: "account", handle: "a", pair: "TSLA" },
        { index: null, type: "keyword", pattern: "moon", handles: ["a", "b"], pair: "TSLA", description: "x" },
      ],
    });
    expect(out.startsWith("defaults:\n  description: Made for @{handle}\n  maxPerHour: 3\nrules:\n")).toBe(true);
    expect(out).toContain(
      "  - type: keyword\n    pattern: moon\n    handles:\n      - a\n      - b\n    pair: TSLA\n    description: x\n",
    );
    expect(inspectRules(out, pairs).resolved).toMatchObject({ ok: true });
  });

  it("refuses an index the file no longer has, and unparsable yaml", () => {
    expect(() =>
      applyRulesEdit("rules:\n  - { type: account, handle: a, pair: TSLA }\n", {
        defaults: null,
        rules: [{ index: 4, type: "account", handle: "a", pair: "TSLA" }],
      }),
    ).toThrow(RulesError);
    expect(() => inspectRules("rules: [", pairs)).toThrow(/does not parse/);
  });

  it("reports an unknown pair the way the bot would, without loading", () => {
    const view = inspectRules("rules:\n  - { type: account, handle: a, pair: NOPE }\n", pairs);
    expect(view.rules).toHaveLength(1);
    expect(view.resolved).toMatchObject({ ok: false });
    if (!view.resolved.ok) expect(view.resolved.error).toContain('unknown pair "NOPE"');
    expect(() => validateRulesText("rules: []\n", pairs)).toThrow(RulesError);
  });
});

describe("saving rules", () => {
  let dir: string;
  let file: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-rules-"));
    file = join(dir, "rules.yaml");
    await writeFile(file, shipped, "utf8");
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("saves when the etag matches and returns the new document", async () => {
    const loaded = await readRulesFile(file);
    expect(loaded.etag).toBe(etagOf(shipped));
    const next = applyRulesEdit(shipped, { defaults: null, rules: rulesOf(shipped).slice(0, 3) });
    const saved = await saveRulesText(file, next, loaded.etag, pairs);
    expect(saved.etag).toBe(etagOf(next));
    expect(await readFile(file, "utf8")).toBe(next);
  });

  it("refuses a stale etag and an invalid result, leaving the file alone", async () => {
    const loaded = await readRulesFile(file);
    await expect(saveRulesText(file, shipped, "stale", pairs)).rejects.toMatchObject({
      code: "etag_conflict",
      status: 409,
    });
    const broken = shipped.replace("pair: TSLA", "pair: NOPE");
    await expect(saveRulesText(file, broken, loaded.etag, pairs)).rejects.toMatchObject({
      code: "invalid_rules",
      status: 400,
    });
    await expect(saveRulesText(file, "rules: [", loaded.etag, pairs)).rejects.toMatchObject({ code: "invalid_yaml" });
    expect(await readFile(file, "utf8")).toBe(shipped);
  });
});
