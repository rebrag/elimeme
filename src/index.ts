import { join } from "node:path";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { buildApp, runChecks } from "./app.js";
import { J7Feed } from "./feed/j7tracker.js";
import { matchTweet } from "./rules/matcher.js";
import { LaunchSkipped } from "./long/launch.js";
import type { TweetEvent } from "./feed/types.js";

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Refuses to start if another bot process holds the lock; two instances would double-launch. */
function acquireLock(stateDir: string): () => void {
  mkdirSync(stateDir, { recursive: true });
  const file = join(stateDir, "bot.lock");
  try {
    const other = Number(readFileSync(file, "utf8").trim());
    if (Number.isInteger(other) && other !== process.pid && isAlive(other)) {
      console.error(`another bot instance is running (pid ${other}); stop it first or delete ${file}`);
      process.exit(1);
    }
  } catch {
    /* no lock file */
  }
  writeFileSync(file, String(process.pid), "utf8");
  return () => {
    try {
      unlinkSync(file);
    } catch {
      /* already gone */
    }
  };
}

async function main(): Promise<void> {
  const app = await buildApp();
  const { log, env } = app;
  const releaseLock = acquireLock(env.STATE_DIR);
  process.on("exit", releaseLock);
  log.info(
    { live: env.LIVE, wallet: app.clients.account.address },
    env.LIVE ? "LIVE MODE: transactions will be sent" : "dry-run mode",
  );

  const checks = await runChecks(app, { requirePrivy: true });
  for (const c of checks) log[c.ok ? "info" : "error"]({ check: c.name }, c.detail);
  const failed = checks.filter((c) => !c.ok);
  if (failed.length > 0 && env.LIVE) {
    log.fatal({ failed: failed.map((f) => f.name) }, "startup checks failed; refusing to start in LIVE mode");
    process.exit(1);
  }
  if (failed.length > 0)
    log.warn({ failed: failed.map((f) => f.name) }, "startup checks failed; continuing in dry-run");

  if (!env.J7_JWT) {
    log.fatal(
      "J7_JWT is not set; the live feed needs a j7tracker session token (see README). Use npm run dry-launch to test without it.",
    );
    process.exit(1);
  }

  const feed = new J7Feed(
    {
      url: env.J7_SOCKET_URL,
      jwt: env.J7_JWT,
      path: process.env["J7_SOCKET_PATH"],
      tweetEvents: process.env["J7_TWEET_EVENTS"]
        ?.split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      captureDir: process.env["J7_CAPTURE"] === "true" ? join("test", "fixtures", "captured") : undefined,
    },
    log,
  );

  let inFlight = 0;
  feed.on("backlog", (tweets: TweetEvent[]) => {
    for (const t of tweets) app.store.markSeen(t.id);
    log.info({ count: tweets.length }, "marked backlog tweets as seen");
  });
  feed.on("tweet", (tweet: TweetEvent) => {
    void handle(tweet);
  });

  async function handle(tweet: TweetEvent): Promise<void> {
    if (app.store.hasSeen(tweet.id)) return;
    app.store.markSeen(tweet.id);
    const match = matchTweet(tweet, app.rules.rules);
    if (!match) {
      log.debug({ id: tweet.id, handle: tweet.authorHandle }, "no rule matched");
      return;
    }
    const { rule } = match;
    const verdict = app.guard.check({
      handle: tweet.authorHandle,
      ruleId: rule.id,
      cooldownMinutes: rule.cooldownMinutes,
      ruleCooldownMinutes: rule.ruleCooldownMinutes,
    });
    if (!verdict.ok) {
      log.warn({ id: tweet.id, handle: tweet.authorHandle, rule: rule.id }, `skipped: ${verdict.reason}`);
      return;
    }
    inFlight += 1;
    const startedAt = new Date();
    log.info(
      {
        id: tweet.id,
        handle: tweet.authorHandle,
        rule: rule.id,
        pair: rule.pair.symbol,
        text: tweet.text.slice(0, 140),
      },
      "MATCH: launching",
    );
    try {
      const result = await app.launcher.launch(tweet, rule);
      const finishedAt = new Date();
      app.store.recordLaunch({
        tweetId: tweet.id,
        tweetUrl: tweet.url,
        handle: tweet.authorHandle,
        ruleId: rule.id,
        pairSymbol: rule.pair.symbol,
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
      log.info(
        { timings: result.timings, feedLagMs: startedAt.getTime() - tweet.receivedAt.getTime() },
        "launch pipeline done",
      );
    } catch (err) {
      if (err instanceof LaunchSkipped) {
        log.info({ id: tweet.id, handle: tweet.authorHandle, rule: rule.id }, `skipped: ${err.reason}`);
        return;
      }
      const finishedAt = new Date();
      log.error({ err: (err as Error).message, id: tweet.id, rule: rule.id }, "launch failed");
      app.store.recordLaunch({
        tweetId: tweet.id,
        tweetUrl: tweet.url,
        handle: tweet.authorHandle,
        ruleId: rule.id,
        pairSymbol: rule.pair.symbol,
        name: "",
        ticker: "",
        dryRun: !env.LIVE,
        txHash: null,
        tokenAddress: null,
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        elapsedMs: finishedAt.getTime() - startedAt.getTime(),
        error: (err as Error).message,
      });
    } finally {
      inFlight -= 1;
    }
  }

  feed.connect();

  // Keep the Privy token warm so a tweet never waits on a refresh.
  const privyTimer = setInterval(() => {
    app.privy.getAccessToken().catch((err: Error) => log.warn({ err: err.message }, "privy keep-warm failed"));
  }, 10 * 60_000);

  const shutdown = async (signal: string) => {
    log.info({ signal, inFlight }, "shutting down");
    clearInterval(privyTimer);
    feed.disconnect();
    await app.store.flush();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err: Error) => {
  console.error(err);
  process.exit(1);
});
