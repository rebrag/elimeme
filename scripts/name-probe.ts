/**
 * Naming-only probe: runs Claude's coin idea for one tweet several times and prints the tickers, names, and
 * image prompts. No image, no Privy, no launch: use it to tune the naming prompt or a new account's pair.
 *
 *   npm run name-probe -- --handle natan_benish --pair ANTHROPICx1L --text "..." [--parent <tweet id>] [--runs 4]
 *   npm run name-probe -- --handle natan_benish --pair ANTHROPICx1L --text-file post.txt --parent <tweet id>
 *
 * --text-file reads the tweet from a file, which is the reliable way to pass multi-line text on Windows.
 */
import { readFileSync } from "node:fs";
import { loadEnv } from "../src/config/env.js";
import { loadPairs } from "../src/config/pairs.js";
import { Brain } from "../src/brain/claude.js";
import { SyndicationParentFetcher } from "../src/feed/parent.js";
import { logger } from "../src/logger.js";
import { SpendLedger, spendFile } from "../src/store/spend.js";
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
      'usage: npm run name-probe -- --handle <handle> --pair <symbol> (--text "<tweet>" | --text-file <path>) [--parent <tweet id>] [--runs N]',
    );
    process.exitCode = 2;
    return;
  }
  const env = loadEnv();
  const pair = (await loadPairs()).find((p) => p.symbol.toUpperCase() === symbol.toUpperCase());
  if (!pair) {
    console.error(`unknown pair ${symbol}`);
    process.exitCode = 2;
    return;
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
  const spend = new SpendLedger(spendFile(env.STATE_DIR), "name-probe", logger);
  const brain = new Brain(env.ANTHROPIC_API_KEY, env.CLAUDE_MODEL, spend);
  try {
    for (let i = 0; i < runs; i++) {
      const t0 = Date.now();
      const idea = await brain.coinIdea(tweet, pair);
      console.log(
        `${String(Date.now() - t0).padStart(5)}ms  ${idea.ticker.padEnd(9)} ${idea.name.padEnd(26)} alt=${idea.alternates.join("/")}`,
      );
      console.log(`         image: ${idea.imagePrompt}`);
    }
  } finally {
    // A failed call is booked too, so the ledger must reach the disk before an error ends the process.
    await spend.flush();
  }
}

await main();
