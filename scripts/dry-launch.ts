/**
 * Runs the full launch pipeline for a synthetic tweet without the feed.
 * Honors LIVE from .env (keep it false unless you mean it).
 *
 *   npm run dry-launch -- --handle elonmusk --text "Cybertruck now comes in pink" [--image https://...]
 */
import { buildApp } from "../src/app.js";
import { matchTweet } from "../src/rules/matcher.js";
import type { TweetEvent } from "../src/feed/types.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const handle = arg("handle");
const text = arg("text");
if (!handle || !text) {
  console.error('usage: npm run dry-launch -- --handle <handle> --text "<tweet text>" [--image <url>]');
  process.exit(2);
}

const app = await buildApp();
const now = new Date();
const tweet: TweetEvent = {
  id: `synthetic-${now.getTime()}`,
  url: `https://x.com/${handle}/status/${now.getTime()}`,
  authorHandle: handle.replace(/^@/, "").toLowerCase(),
  authorName: handle,
  text,
  mediaUrls: arg("image") ? [arg("image") as string] : [],
  kind: "original",
  createdAt: now,
  receivedAt: now,
  raw: null,
};
const match = matchTweet(tweet, app.rules.rules);
if (!match) {
  console.error(`no rule matched @${tweet.authorHandle}: "${text}"`);
  process.exit(1);
}
app.log.info({ rule: match.rule.id, pair: match.rule.pair.symbol, live: app.env.LIVE }, "matched; running pipeline");
const startedAt = new Date();
let result;
try {
  result = await app.launcher.launch(tweet, match.rule);
} catch (err) {
  const finishedAt = new Date();
  app.store.recordLaunch({
    tweetId: tweet.id,
    tweetUrl: tweet.url,
    handle: tweet.authorHandle,
    ruleId: match.rule.id,
    pairSymbol: match.rule.pair.symbol,
    name: "",
    ticker: "",
    dryRun: !app.env.LIVE,
    txHash: null,
    tokenAddress: null,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    elapsedMs: finishedAt.getTime() - startedAt.getTime(),
    error: (err as Error).message,
  });
  await app.store.flush();
  throw err;
}
const finishedAt = new Date();
app.store.recordLaunch({
  tweetId: tweet.id,
  tweetUrl: tweet.url,
  handle: tweet.authorHandle,
  ruleId: match.rule.id,
  pairSymbol: match.rule.pair.symbol,
  name: result.name,
  ticker: result.ticker,
  dryRun: result.dryRun,
  txHash: result.txHash,
  tokenAddress: result.tokenAddress,
  startedAt: startedAt.toISOString(),
  finishedAt: finishedAt.toISOString(),
  elapsedMs: finishedAt.getTime() - startedAt.getTime(),
  error: null,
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
await app.store.flush();
