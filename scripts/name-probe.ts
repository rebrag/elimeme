/**
 * Naming-only probe: runs Claude's coin idea for one tweet several times and prints every candidate (ticker, name
 * and logo scene). No image, no Privy, no launch: use it to compare ticker and name versions, or a new account's
 * pair, against the real API for a few cents.
 *
 *   npm run name-probe -- --handle natan_benish --pair ANTHROPICx1L --text "..." [--parent <tweet id>] [--runs 4]
 *   npm run name-probe -- --handle natan_benish --pair ANTHROPICx1L --text-file post.txt --parent <tweet id>
 *   npm run name-probe -- --handle elonmusk --pair TSLA --text "..." --ticker company --name spelled-joke
 *   npm run name-probe -- --handle elonmusk --pair TSLA --text "..." --pair-source namer   (Claude picks the pair)
 *   npm run name-probe -- ... --show-prompt   (prints the composed system prompt once)
 *
 * The versions default to the .env seeds (PAIR_SOURCE, TICKER_SOURCE, NAME_SOURCE), not to settings.json: the bot
 * follows the file, this probe follows the environment and the flags.
 * --text-file reads the tweet from a file, which is the reliable way to pass multi-line text on Windows.
 */
import { readFileSync } from "node:fs";
import { loadEnv } from "../src/config/env.js";
import { NAME_SOURCES, PAIR_SOURCES, TICKER_SOURCES } from "../src/config/decisions.js";
import { loadPairs, pairChoices } from "../src/config/pairs.js";
import { seedsFromEnv } from "../src/config/settings.js";
import { Brain, type Pairing } from "../src/brain/claude.js";
import { composeSystem } from "../src/brain/namer-prompts.js";
import { SyndicationParentFetcher } from "../src/feed/parent.js";
import { logger } from "../src/logger.js";
import { SpendLedger, spendFile } from "../src/store/spend.js";
import type { NameSource, PairSource, TickerSource } from "../src/dashboard/types.js";
import type { TweetEvent } from "../src/feed/types.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function pick<T extends string>(name: string, allowed: readonly T[], fallback: T): T {
  const v = arg(name);
  if (v === undefined) return fallback;
  if (!(allowed as readonly string[]).includes(v)) {
    throw new Error(`--${name} must be one of ${allowed.join(", ")}, got "${v}"`);
  }
  return v as T;
}

async function main(): Promise<void> {
  const handle = arg("handle")?.replace(/^@/, "").toLowerCase();
  const symbol = arg("pair");
  const textFile = arg("text-file");
  const text = textFile ? readFileSync(textFile, "utf8").trim() : arg("text");
  const parentId = arg("parent");
  const runs = Number(arg("runs") ?? "3");
  if (!handle || !symbol || !text) {
    console.error(
      'usage: npm run name-probe -- --handle <handle> --pair <symbol> (--text "<tweet>" | --text-file <path>) [--parent <tweet id>] [--runs N] [--ticker <version>] [--name <version>] [--pair-source rule|namer] [--show-prompt]',
    );
    process.exitCode = 2;
    return;
  }
  const env = loadEnv();
  const seeds = seedsFromEnv(env);
  const versions = {
    ticker: pick<TickerSource>("ticker", TICKER_SOURCES, seeds.tickerSource),
    name: pick<NameSource>("name", NAME_SOURCES, seeds.nameSource),
  };
  const pairSource = pick<PairSource>("pair-source", PAIR_SOURCES, seeds.pairSource);
  const pairs = await loadPairs();
  const pair = pairs.find((p) => p.symbol.toUpperCase() === symbol.toUpperCase());
  if (!pair) {
    console.error(`unknown pair ${symbol}`);
    process.exitCode = 2;
    return;
  }
  const pairing: Pairing =
    pairSource === "namer" ? { mode: "namer", choices: pairChoices(pairs), fallback: pair } : { mode: "fixed", pair };
  if (process.argv.includes("--show-prompt")) {
    for (const block of composeSystem(versions, pairing)) console.log(`${block.text}\n---`);
  }
  const parent = parentId ? await new SyndicationParentFetcher(logger).fetch(parentId) : undefined;
  const now = new Date();
  const tweet: TweetEvent = {
    id: "probe",
    url: "https://x.com/i/status/probe",
    authorHandle: handle,
    authorName: handle,
    text,
    mediaUrls: [],
    kind: parent ? "reply" : "original",
    parent,
    createdAt: now,
    receivedAt: now,
    raw: null,
  };
  if (parent) console.log(`parent @${parent.authorHandle}: ${parent.text.replace(/\s+/g, " ").slice(0, 160)}`);
  console.log(
    `ticker: ${versions.ticker}  name: ${versions.name}  pair: ${pairSource === "namer" ? `Claude picks (fallback ${pair.symbol})` : pair.symbol}  model: ${env.CLAUDE_MODEL}`,
  );
  const spend = new SpendLedger(spendFile(env.STATE_DIR), "name-probe", logger);
  const brain = new Brain(env.ANTHROPIC_API_KEY, env.CLAUDE_MODEL, spend);
  try {
    for (let i = 0; i < runs; i++) {
      const t0 = Date.now();
      const named = await brain.coinIdea(tweet, pairing, { versions });
      const pairNote =
        named.pairOutcome === "rule"
          ? ""
          : `  pair: ${named.pair.symbol} (${named.pairOutcome}, wrote "${named.pick}")`;
      console.log(`${String(Date.now() - t0).padStart(5)}ms  keyword: ${named.idea.keyword}${pairNote}`);
      for (const c of named.idea.candidates) {
        console.log(`         ${c.ticker.padEnd(12)} ${c.name.padEnd(40)} | ${c.imagePrompt}`);
      }
    }
  } finally {
    // A failed call is booked too, so the ledger must reach the disk before an error ends the process.
    await spend.flush();
  }
}

await main();
