/**
 * Naming-only probe: runs Claude's coin idea for one tweet several times and prints the tickers, names, and
 * image prompts. No image, no Privy, no launch: use it to tune the naming prompt or a new account's pair.
 *
 *   npm run name-probe -- --handle natan_benish --pair ANTHROPICx1L --text "..." [--parent <tweet id>] [--runs 4]
 *   npm run name-probe -- --handle natan_benish --pair ANTHROPICx1L --text-file post.txt --parent <tweet id>
 *   npm run name-probe -- --handle vitalikbuterin --pair auto --fallback AI --text "..."   (the namer picks the pair)
 *
 * --text-file reads the tweet from a file, which is the reliable way to pass multi-line text on Windows.
 */
import { readFileSync } from "node:fs";
import { loadEnv } from "../src/config/env.js";
import { loadPairs, pairChoices } from "../src/config/pairs.js";
import { AUTO_PAIR } from "../src/config/rules.js";
import type { Pairing } from "../src/brain/claude.js";
import { Brain } from "../src/brain/claude.js";
import { SyndicationParentFetcher } from "../src/feed/parent.js";
import { logger } from "../src/logger.js";
import type { TweetEvent } from "../src/feed/types.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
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
      'usage: npm run name-probe -- --handle <handle> --pair <symbol|auto> [--fallback <symbol>] (--text "<tweet>" | --text-file <path>) [--parent <tweet id>] [--runs N]',
    );
    process.exitCode = 2;
    return;
  }
  const env = loadEnv();
  const pairs = await loadPairs();
  const find = (s: string) => pairs.find((p) => p.symbol.toUpperCase() === s.toUpperCase());
  let pairing: Pairing;
  if (symbol.toLowerCase() === AUTO_PAIR) {
    const fallback = find(arg("fallback") ?? "AI");
    if (!fallback) {
      console.error(`unknown fallback pair ${arg("fallback")}`);
      process.exitCode = 2;
      return;
    }
    pairing = { mode: "auto", choices: pairChoices(pairs), fallback };
  } else {
    const pair = find(symbol);
    if (!pair) {
      console.error(`unknown pair ${symbol}`);
      process.exitCode = 2;
      return;
    }
    pairing = { mode: "fixed", pair };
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
  const brain = new Brain(env.ANTHROPIC_API_KEY, env.CLAUDE_MODEL);
  for (let i = 0; i < runs; i++) {
    const t0 = Date.now();
    const { idea, pair, pairSource, pick } = await brain.coinIdea(tweet, pairing);
    const pairNote =
      pairing.mode === "auto" ? `  pair=${pair.symbol} (${pairSource}${pick ? `, wrote "${pick}"` : ""})` : "";
    console.log(
      `${String(Date.now() - t0).padStart(5)}ms  ${idea.launch ? "LAUNCH " : "refuse "}${String(idea.score).padStart(2)}/10  ${idea.ticker.padEnd(12)} ${idea.name.padEnd(26)} alt=${idea.alternates.join("/")}${pairNote}`,
    );
    console.log(`         joke:  ${idea.joke}`);
    console.log(`         image: ${idea.imagePrompt}`);
  }
}

await main();
