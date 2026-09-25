/**
 * Runs the full launch pipeline for a synthetic tweet without the feed.
 * Honors LIVE from .env (keep it false unless you mean it).
 *
 *   npm run dry-launch -- --handle elonmusk --text "Cybertruck now comes in pink" [--image https://...]
 *   npm run dry-launch -- --handle elonmusk --text "Yes" --parent 2098858181510259151   (a reply; parent is looked up)
 *   npm run dry-launch -- --handle elonmusk --text "lol" --parent <id> --kind quote
 *   npm run dry-launch -- --handle natan_benish --text-file post.txt --parent <id>
 *
 * --text-file reads the tweet from a file: on Windows a multi-line --text is cut at the first newline.
 */
import { readFileSync } from "node:fs";
import { buildApp } from "../src/app.js";
import { matchTweet } from "../src/rules/matcher.js";
import { failedPair, LaunchSkipped } from "../src/long/launch.js";
import type { LaunchDecisions, LaunchImage } from "../src/dashboard/types.js";
import type { TweetEvent, TweetKind } from "../src/feed/types.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const handle = arg("handle");
  const textFile = arg("text-file");
  const text = textFile ? readFileSync(textFile, "utf8").trim() : arg("text");
  const parentId = arg("parent");
  const kindArg = arg("kind");
  if (!handle || !text || (kindArg && !["original", "reply", "quote"].includes(kindArg))) {
    console.error(
      'usage: npm run dry-launch -- --handle <handle> (--text "<tweet text>" | --text-file <path>) [--image <url>] [--parent <tweet id>] [--kind original|reply|quote]',
    );
    process.exitCode = 2;
    return;
  }
  const kind = (kindArg ?? (parentId ? "reply" : "original")) as TweetKind;

  const app = await buildApp({ spendSource: "dry-launch" });
  const now = new Date();
  const tweet: TweetEvent = {
    id: `synthetic-${now.getTime()}`,
    url: `https://x.com/${handle}/status/${now.getTime()}`,
    authorHandle: handle.replace(/^@/, "").toLowerCase(),
    authorName: handle,
    text,
    mediaUrls: arg("image") ? [arg("image") as string] : [],
    kind,
    // Only the id is known, as in the live feed; the launcher looks the rest up.
    parent: parentId
      ? {
          id: parentId,
          url: `https://x.com/i/status/${parentId}`,
          authorHandle: "",
          authorName: "",
          text: "",
          mediaUrls: [],
        }
      : undefined,
    createdAt: now,
    receivedAt: now,
    raw: null,
  };
  const match = matchTweet(tweet, app.rules.rules);
  if (!match) {
    console.error(
      `no rule matched @${tweet.authorHandle} (${kind}${tweet.mediaUrls.length ? ", with image" : ""}): "${text}"`,
    );
    process.exitCode = 1;
    return;
  }
  app.log.info(
    { rule: match.rule.id, pair: match.rule.pair.symbol, mode: app.effectiveMode() },
    "matched; running pipeline",
  );
  const startedAt = new Date();
  const record = (over: {
    name: string;
    ticker: string;
    dryRun: boolean;
    txHash: string | null;
    tokenAddress: string | null;
    error: string | null;
    pairSymbol: string;
    image?: LaunchImage;
    decisions?: LaunchDecisions;
  }) => {
    const finishedAt = new Date();
    app.store.recordLaunch({
      tweetId: tweet.id,
      tweetUrl: tweet.url,
      handle: tweet.authorHandle,
      ruleId: match.rule.id,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      elapsedMs: finishedAt.getTime() - startedAt.getTime(),
      ...over,
    });
  };

  let result;
  try {
    result = await app.launcher.launch(tweet, match.rule);
  } catch (err) {
    const dryRun = app.effectiveMode() !== "live";
    if (err instanceof LaunchSkipped) {
      console.log(`skipped: ${err.reason}`);
      app.spend.outcome(tweet.id, "skipped", err.reason, dryRun);
      await Promise.all([app.store.flush(), app.spend.flush()]);
      return;
    }
    record({
      name: "",
      ticker: "",
      dryRun,
      txHash: null,
      tokenAddress: null,
      error: (err as Error).message,
      pairSymbol: failedPair(err, match.rule).symbol,
    });
    app.spend.outcome(tweet.id, "failed", (err as Error).message, dryRun);
    await Promise.all([app.store.flush(), app.spend.flush()]);
    throw err;
  }
  app.spend.outcome(tweet.id, "launched", `${result.name} ($${result.ticker})`, result.dryRun);
  record({
    name: result.name,
    ticker: result.ticker,
    dryRun: result.dryRun,
    txHash: result.txHash,
    tokenAddress: result.tokenAddress,
    error: null,
    pairSymbol: result.pair.symbol,
    image: result.image,
    decisions: result.decisions,
  });
  console.log(
    JSON.stringify(
      {
        ...result,
        prepared: {
          ...result.prepared,
          data: `${result.prepared.data.slice(0, 20)}... (${result.prepared.data.length} chars)`,
        },
      },
      null,
      2,
    ),
  );
  await Promise.all([app.store.flush(), app.spend.flush()]);
}

await main();
