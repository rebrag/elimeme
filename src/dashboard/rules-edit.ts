/**
 * Editing rules.yaml from the dashboard without losing what makes the file readable: comments, blank lines and
 * the one-line flow rules. Edits go through the yaml Document API, so only the values that changed are touched,
 * and every save is validated with the bot's own loader before it lands.
 */
import { createHash } from "node:crypto";
import { readFile, rename, stat, writeFile } from "node:fs/promises";
import { isMap, isSeq, parseDocument, type Document, type YAMLMap, type YAMLSeq } from "yaml";
import type { Pair } from "../config/pairs.js";
import { resolveRules } from "../config/rules.js";
import type { RawRule, RawRulesDefaults, RulesEdit, RulesView } from "./types.js";

export class RulesError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409,
    readonly code: "invalid_rules" | "invalid_yaml" | "etag_conflict",
  ) {
    super(message);
    this.name = "RulesError";
  }
}

export interface RulesDocument {
  text: string;
  etag: string;
  mtimeMs: number;
}

export function etagOf(text: string): string {
  return createHash("sha1").update(text, "utf8").digest("hex");
}

export async function readRulesFile(file: string): Promise<RulesDocument> {
  const [text, info] = await Promise.all([readFile(file, "utf8"), stat(file)]);
  return { text, etag: etagOf(text), mtimeMs: info.mtimeMs };
}

/** Every key a rule may carry, in the order a new rule is written. */
const RULE_KEYS = [
  "type",
  "id",
  "handle",
  "pattern",
  "handles",
  "pair",
  "fallbackPair",
  "keyword",
  "fallbackImage",
  "image",
  "requireImage",
  "requireMeme",
  "minWords",
  "minScore",
  "includeReplies",
  "includeRetweets",
  "includeQuotes",
  "cooldownMinutes",
  "ruleCooldownMinutes",
  "description",
] as const satisfies readonly (keyof RawRule)[];

const DEFAULT_KEYS = [
  "cooldownMinutes",
  "ruleCooldownMinutes",
  "includeReplies",
  "includeRetweets",
  "includeQuotes",
  "description",
  "maxPerHour",
  "maxPerDay",
  "fallbackPair",
] as const satisfies readonly (keyof RawRulesDefaults)[];

function parse(text: string): Document {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) {
    throw new RulesError(
      `rules.yaml does not parse: ${doc.errors.map((e) => e.message).join("; ")}`,
      400,
      "invalid_yaml",
    );
  }
  return doc;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export type RulesInspection = Pick<RulesView, "defaults" | "rules" | "resolved">;

/** What the file says (best effort even when it would not load) and whether the bot could load it. */
export function inspectRules(text: string, pairs: Pair[]): RulesInspection {
  const js: unknown = parse(text).toJS();
  const root = isRecord(js) ? js : {};
  const defaults = isRecord(root["defaults"]) ? (root["defaults"] as RawRulesDefaults) : null;
  const rules = Array.isArray(root["rules"]) ? (root["rules"].filter(isRecord) as unknown as RawRule[]) : [];
  let resolved: RulesInspection["resolved"];
  try {
    resolved = { ok: true, ids: resolveRules(js, pairs).rules.map((r) => r.id) };
  } catch (err) {
    resolved = { ok: false, error: (err as Error).message };
  }
  return { defaults, rules, resolved };
}

/** A rule is written on one line, like the bulk of the shipped file, unless it carries long or nested values. */
function preferFlow(rule: RawRule): boolean {
  return !rule.description && !rule.pattern && !rule.handles && Object.keys(rule).length <= 8;
}

function setKeys<K extends string>(
  doc: Document,
  map: YAMLMap,
  keys: readonly K[],
  values: Partial<Record<K, unknown>>,
): void {
  for (const key of keys) {
    const value = values[key];
    if (value === undefined) {
      if (map.has(key)) map.delete(key);
    } else if (Array.isArray(value)) {
      map.set(key, doc.createNode(value));
    } else {
      map.set(key, value);
    }
  }
}

/**
 * Rewrites the defaults and the rule list to match the edit. Rules that carry an index keep their node, so their
 * comments and layout survive; new rules are created fresh; rules missing from the list are dropped.
 */
export function applyRulesEdit(text: string, edit: Pick<RulesEdit, "defaults" | "rules">): string {
  const doc = parse(text);

  if (edit.defaults === null) {
    if (doc.has("defaults")) doc.delete("defaults");
  } else {
    let map = doc.get("defaults", true);
    if (!isMap(map)) {
      // A new defaults block goes first, where the shipped file keeps it, not after the rules.
      const pair = doc.createPair("defaults", {});
      if (isMap(doc.contents)) doc.contents.items.unshift(pair);
      else doc.set("defaults", pair.value);
      map = doc.get("defaults", true);
    }
    setKeys(doc, map as YAMLMap, DEFAULT_KEYS, edit.defaults);
  }

  let seq = doc.get("rules", true);
  if (!isSeq(seq)) {
    doc.set("rules", doc.createNode([]));
    seq = doc.get("rules", true);
  }
  const list = seq as YAMLSeq;
  const items: unknown[] = [];
  for (const rule of edit.rules) {
    const { index, ...raw } = rule;
    const existing = index !== null ? list.items[index] : undefined;
    if (index !== null && !isMap(existing)) {
      throw new RulesError(
        `rule ${index} does not exist in the file any more; reload and try again`,
        409,
        "etag_conflict",
      );
    }
    if (isMap(existing)) {
      setKeys(doc, existing, RULE_KEYS, raw);
      items.push(existing);
    } else {
      const ordered: Record<string, unknown> = {};
      for (const key of RULE_KEYS) if (raw[key] !== undefined) ordered[key] = raw[key];
      const node = doc.createNode(ordered) as YAMLMap;
      node.flow = preferFlow(raw);
      items.push(node);
    }
  }
  list.items = items;

  // lineWidth 0 keeps every flow rule on its own line instead of folding long ones at 80 columns, and the file keeps
  // whichever line ending it had (a Windows checkout has CRLF; the library always emits LF).
  const out = doc.toString({ lineWidth: 0 });
  return text.includes("\r\n") ? out.replace(/\r?\n/g, "\r\n") : out;
}

/** Validates the text with the bot's loader; the error message is what the bot would log. */
export function validateRulesText(text: string, pairs: Pair[]): void {
  const js: unknown = parse(text).toJS();
  try {
    resolveRules(js, pairs);
  } catch (err) {
    throw new RulesError((err as Error).message, 400, "invalid_rules");
  }
}

/**
 * Writes new file text, provided the file still matches the etag the editor loaded and the bot would accept the
 * result. A rejected save leaves the file untouched.
 */
export async function saveRulesText(
  file: string,
  nextText: string,
  expectedEtag: string,
  pairs: Pair[],
): Promise<RulesDocument> {
  validateRulesText(nextText, pairs);
  const current = await readRulesFile(file);
  if (current.etag !== expectedEtag) {
    throw new RulesError("rules.yaml changed since it was loaded; reload and try again", 409, "etag_conflict");
  }
  const tmp = `${file}.tmp`;
  await writeFile(tmp, nextText, "utf8");
  await rename(tmp, file);
  return readRulesFile(file);
}
