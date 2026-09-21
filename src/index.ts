import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildApp, runChecks, type App } from "./app.js";
import { loadRules, type ResolvedRule } from "./config/rules.js";
import { describeEstimate, estimateLaunch, rulesCostFromConfig } from "./config/pricing.js";
import { readSettings, settingsFile } from "./config/settings.js";
import { formatVersion } from "./config/version.js";
import type { Settings } from "./dashboard/types.js";
import { ensureTracked, J7Accounts } from "./feed/j7accounts.js";
import { J7Feed } from "./feed/j7tracker.js";
import { matchTweet } from "./rules/matcher.js";
import { failedPair, LaunchRefused, LaunchSkipped, refusalRecord } from "./long/launch.js";
import { stampFile, watchFile } from "./runtime/file-watch.js";
import { startHeartbeat } from "./runtime/heartbeat.js";
import { registryDir } from "./runtime/registry.js";
import { BotStatus } from "./runtime/status.js";
import { acquireWalletLock, WalletLockHeld, type WalletLock } from "./runtime/wallet-lock.js";
import type { TweetEvent } from "./feed/types.js";

/** How long a dashboard-requested stop waits for in-flight launches when the request does not say. */
const DEFAULT_DRAIN_MS = 90_000;
/**
 * How often a bot that wants to be live but was refused (a check failed, the wallet lock was held) tries again.
 * The usual causes pass on their own: a Cloudflare challenge on long.xyz, an RPC blip, a wallet topped up.
 */
const LIVE_RETRY_MS = 60_000;
/** How often the rules are compared with j7tracker's account list between rule changes; the pool can shrink. */
const TRACKING_RECHECK_MS = 30 * 60_000;

/** Every handle the rules listen to; a keyword rule without handles listens to the whole feed and names none. */
function ruleHandles(rules: readonly ResolvedRule[]): string[] {
  return rules.flatMap((r) => (r.type === "account" ? (r.handle ? [r.handle] : []) : (r.handles ?? [])));
}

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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const app: App = await buildApp({ liveGranted: false });
  const { log, env } = app;
  const releaseLock = acquireLock(env.STATE_DIR);
  process.on("exit", releaseLock);
  const wallet = app.clients.account.address;
  const settingsPath = settingsFile(env.STATE_DIR);
  const rulesPath = resolve(env.RULES_FILE);

  // Announce ourselves before the checks, so a dashboard sees "starting" rather than nothing for a few seconds.
  const instanceId = randomUUID();
  const status = new BotStatus({
    instanceId,
    launchId: env.ELIMEME_LAUNCH_ID ?? null,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    cwd: process.cwd(),
    stateDir: resolve(env.STATE_DIR),
    rulesFile: rulesPath,
    cacheDir: resolve(env.CACHE_DIR),
    logFile: env.ELIMEME_LOG_FILE ? resolve(env.ELIMEME_LOG_FILE) : null,
    wallet,
    envLive: env.LIVE,
    build: app.version,
  });
  status.applySettings(app.settings.current, app.effectiveMode(), { error: app.settings.error });
  status.rulesLoaded((await stampFile(rulesPath))?.mtimeMs ?? null, app.rules.rules.length);
  const heartbeat = startHeartbeat({
    dir: registryDir(env.ELIMEME_HOME),
    status,
    onStop: (control) => void stop(`dashboard (${control.by})`, control.drainTimeoutMs),
    log,
  });
  await heartbeat.tick();
  log.info(
    {
      version: formatVersion(app.version),
      wallet,
      envLive: env.LIVE,
      mode: app.settings.current.mode,
      pid: process.pid,
      creditsPerLaunch: describeEstimate(estimateLaunch(app.settings.current, rulesCostFromConfig(app.rules))),
    },
    "bot starting",
  );

  const fatal = async (message: string, details: Record<string, unknown> = {}): Promise<never> => {
    log.fatal(details, message);
    await heartbeat.stop();
    process.exit(1);
  };

  // ---- live grant: the wallet lock plus passing checks, taken when the mode is live and released when it is not ----
  let walletLock: WalletLock | null = null;
  /** The attempt in progress, so a settings reload and the retry timer never take the lock twice. */
  let granting: Promise<string | null> | null = null;
  /** Whether a live grant has already run the startup checks, so a refused start does not run them twice. */
  let checksRan = false;

  function grantLive(): Promise<string | null> {
    if (!granting) granting = grantLiveNow().finally(() => (granting = null));
    return granting;
  }

  async function grantLiveNow(): Promise<string | null> {
    if (app.liveGranted) return null;
    if (!env.LIVE) return "LIVE=false in the environment; this process can only dry-run";
    try {
      walletLock = await acquireWalletLock(env.ELIMEME_HOME, wallet, {
        pid: process.pid,
        instanceId,
        cwd: process.cwd(),
        stateDir: resolve(env.STATE_DIR),
      });
    } catch (err) {
      return err instanceof WalletLockHeld ? err.message : `wallet lock failed: ${(err as Error).message}`;
    }
    const checks = await runChecks(app, { requirePrivy: true, live: true });
    checksRan = true;
    status.setChecks(checks);
    for (const c of checks) log[c.ok ? "info" : "error"]({ check: c.name }, c.detail);
    const failed = checks.filter((c) => !c.ok).map((c) => c.name);
    if (failed.length > 0) {
      await walletLock.release();
      walletLock = null;
      return `checks failed: ${failed.join(", ")}`;
    }
    app.liveGranted = true;
    log.warn({ wallet }, "LIVE MODE: transactions will be sent");
    return null;
  }

  /** The timer's attempt: only while live is wanted and not held; the record and the log say how it went. */
  async function retryLive(): Promise<void> {
    if (app.liveGranted || app.settings.current.mode !== "live" || !env.LIVE) return;
    const refused = await grantLive();
    status.applySettings(app.settings.current, app.effectiveMode(), {
      error: app.settings.error,
      liveRefused: refused,
    });
    if (refused) log.warn({ reason: refused }, `live still refused; trying again in ${LIVE_RETRY_MS / 1000}s`);
    else log.info("live granted on retry");
  }

  async function revokeLive(): Promise<void> {
    app.liveGranted = false;
    if (walletLock) {
      await walletLock.release();
      walletLock = null;
    }
  }

  // ---- startup checks. A live start whose checks fail is not fatal: the bot comes up dry with the reason on
  // the registry record (the Bot panel shows "live requested" with it) and retries the grant every minute ----
  let liveRefused: string | null = null;
  if (app.settings.current.mode === "live") {
    liveRefused = await grantLive();
    if (liveRefused && env.LIVE) {
      log.error(
        { reason: liveRefused },
        `live refused at start; running dry and retrying every ${LIVE_RETRY_MS / 1000}s`,
      );
    }
  }
  if (!app.liveGranted) {
    if (!checksRan) {
      const checks = await runChecks(app, { requirePrivy: true, live: false });
      status.setChecks(checks);
      for (const c of checks) log[c.ok ? "info" : "error"]({ check: c.name }, c.detail);
      const failed = checks.filter((c) => !c.ok);
      if (failed.length > 0)
        log.warn({ failed: failed.map((f) => f.name) }, "startup checks failed; continuing without sending");
    }
    log.info({ mode: app.effectiveMode(), liveRefused }, liveRefused ? "live refused; running dry" : "dry-run mode");
  }
  status.applySettings(app.settings.current, app.effectiveMode(), { error: app.settings.error, liveRefused });

  if (!env.J7_JWT) {
    await fatal(
      "J7_JWT is not set; the live feed needs a j7tracker session token (see README). Use npm run dry-launch to test without it.",
    );
  }

  // ---- the accounts the feed carries: every handle the rules name is added to this login's j7tracker feed when
  // the server allows it, and the rest are reported so the Rules view can say why a rule cannot fire ----
  const accounts = new J7Accounts({ jwt: env.J7_JWT as string, baseUrl: env.J7_API_URL });
  let trackingRun: Promise<void> | null = null;
  let trackingAgain = false;
  function syncTracking(): Promise<void> {
    // A rules change during a pass queues one more pass, so the last file always gets checked.
    if (trackingRun) {
      trackingAgain = true;
      return trackingRun;
    }
    trackingRun = (async () => {
      do {
        trackingAgain = false;
        try {
          const result = await ensureTracked(accounts, ruleHandles(app.rules.rules));
          status.trackingChecked(result.untracked);
          if (result.added.length > 0) log.info({ added: result.added }, "added accounts to the j7tracker feed");
          for (const u of result.untracked) {
            log.warn(
              { handle: u.handle, reason: u.reason },
              "account is not on the j7tracker feed; its rule cannot fire",
            );
          }
          log.info(
            { tracked: result.tracked.length, untracked: result.untracked.length, slots: result.slots },
            "j7tracker accounts checked",
          );
        } catch (err) {
          const message = (err as Error).message;
          status.trackingFailed(message);
          log.warn({ err: message }, "could not check the j7tracker accounts");
        }
      } while (trackingAgain);
      trackingRun = null;
    })();
    return trackingRun;
  }
  void syncTracking();
  const trackingTimer = setInterval(() => void syncTracking(), TRACKING_RECHECK_MS);

  // ---- hot reload: settings.json and rules.yaml are re-read when they change on disk ----
  async function reloadSettings(): Promise<void> {
    let next: Settings;
    try {
      next = (await readSettings(env.STATE_DIR, app.seeds)).settings;
    } catch (err) {
      const message = (err as Error).message;
      status.settingsRejected(message);
      log.error({ err: message, file: settingsPath }, "settings.json rejected; previous settings stay in force");
      return;
    }
    app.settings.current = next;
    app.settings.error = null;
    let refused: string | null = null;
    if (next.mode === "live") refused = await grantLive();
    else await revokeLive();
    status.applySettings(next, app.effectiveMode(), { liveRefused: refused });
    log.info(
      {
        revision: next.revision,
        mode: next.mode,
        effectiveMode: app.effectiveMode(),
        imageSource: next.imageSource,
        reuseMissPolicy: next.reuseMissPolicy,
        liveRefused: refused,
      },
      "settings applied",
    );
  }

  async function reloadRules(mtimeMs: number | null): Promise<void> {
    try {
      const next = await loadRules(env.RULES_FILE);
      app.rules = next;
      status.rulesLoaded(mtimeMs, next.rules.length);
      log.info({ count: next.rules.length, rules: next.rules.map((r) => r.id) }, "rules reloaded");
      void syncTracking();
    } catch (err) {
      const message = (err as Error).message;
      status.rulesRejected(mtimeMs, message);
      log.error({ err: message, file: rulesPath }, "rules.yaml rejected; previous rules stay in force");
    }
  }

  const onWatchError = (what: string) => (err: Error) => log.warn({ err: err.message }, `${what} watch failed`);
  const settingsWatch = watchFile(settingsPath, () => reloadSettings(), {
    baseline: await stampFile(settingsPath),
    onError: onWatchError("settings"),
  });
  const rulesWatch = watchFile(rulesPath, (stamp) => reloadRules(stamp?.mtimeMs ?? null), {
    baseline: await stampFile(rulesPath),
    onError: onWatchError("rules"),
  });

  // ---- the feed ----
  const feed = new J7Feed(
    {
      url: env.J7_SOCKET_URL,
      jwt: env.J7_JWT as string,
      path: process.env["J7_SOCKET_PATH"],
      tweetEvents: process.env["J7_TWEET_EVENTS"]
        ?.split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      captureDir: process.env["J7_CAPTURE"] === "true" ? join("test", "fixtures", "captured") : undefined,
    },
    log,
  );

  feed.on("connected", () => status.feedConnected(true));
  feed.on("disconnected", () => status.feedConnected(false));
  feed.on("backlog", (tweets: TweetEvent[]) => {
    for (const t of tweets) app.store.markSeen(t.id);
    status.backlogSeen(tweets);
    log.info({ count: tweets.length }, "marked backlog tweets as seen");
  });
  feed.on("tweet", (tweet: TweetEvent) => {
    void handle(tweet);
  });

  async function handle(tweet: TweetEvent): Promise<void> {
    if (app.store.hasSeen(tweet.id)) return;
    app.store.markSeen(tweet.id);
    status.tweetSeen(tweet);
    const match = matchTweet(tweet, app.rules.rules);
    if (!match) {
      log.debug({ id: tweet.id, handle: tweet.authorHandle }, "no rule matched");
      return;
    }
    const { rule } = match;
    const mode = app.effectiveMode();
    if (mode === "paused") {
      status.tweetOutcome(tweet.id, "paused", { rule: rule.id });
      log.info({ id: tweet.id, handle: tweet.authorHandle, rule: rule.id }, "paused: not launching");
      return;
    }
    const verdict = app.guard.check({
      handle: tweet.authorHandle,
      ruleId: rule.id,
      cooldownMinutes: rule.cooldownMinutes,
      ruleCooldownMinutes: rule.ruleCooldownMinutes,
    });
    if (!verdict.ok) {
      status.tweetOutcome(tweet.id, "skipped", { rule: rule.id, detail: verdict.reason });
      log.warn({ id: tweet.id, handle: tweet.authorHandle, rule: rule.id }, `skipped: ${verdict.reason}`);
      return;
    }
    status.launchStarted();
    status.tweetOutcome(tweet.id, "launching", { rule: rule.id });
    const startedAt = new Date();
    log.info(
      {
        id: tweet.id,
        handle: tweet.authorHandle,
        rule: rule.id,
        pair: rule.autoPair ? "auto" : rule.pair.symbol,
        mode,
        text: tweet.text.slice(0, 140),
      },
      "MATCH: launching",
    );
    try {
      const result = await app.launcher.launch(tweet, rule);
      const finishedAt = new Date();
      status.tweetOutcome(tweet.id, "launched", {
        detail: `${result.name} ($${result.ticker}) ${result.idea.score}/10${result.dryRun ? " (dry run)" : ""}`,
      });
      app.store.recordLaunch({
        tweetId: tweet.id,
        tweetUrl: tweet.url,
        handle: tweet.authorHandle,
        ruleId: rule.id,
        pairSymbol: result.pair.symbol,
        name: result.name,
        ticker: result.ticker,
        dryRun: result.dryRun,
        txHash: result.txHash,
        tokenAddress: result.tokenAddress,
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        elapsedMs: finishedAt.getTime() - startedAt.getTime(),
        error: null,
        verdict: {
          score: result.idea.score,
          joke: result.idea.joke,
          threshold: rule.minScore,
          hook: result.idea.hook,
        },
      });
      log.info(
        { timings: result.timings, feedLagMs: startedAt.getTime() - tweet.receivedAt.getTime() },
        "launch pipeline done",
      );
    } catch (err) {
      if (err instanceof LaunchRefused) {
        const { idea } = err;
        status.tweetOutcome(tweet.id, "refused", {
          detail: `${idea.name} ($${idea.ticker}) ${idea.score}/10: ${idea.joke}`,
        });
        app.store.recordRefusal(
          refusalRecord(err, {
            tweet,
            rule,
            model: app.settings.current.claudeModel,
            dryRun: mode !== "live",
            startedAt,
            finishedAt: new Date(),
          }),
        );
        log.info(
          { id: tweet.id, handle: tweet.authorHandle, rule: rule.id, idea },
          `refused: not funny enough (${idea.score}/${err.threshold})`,
        );
        return;
      }
      if (err instanceof LaunchSkipped) {
        status.tweetOutcome(tweet.id, "skipped", { detail: err.reason });
        log.info({ id: tweet.id, handle: tweet.authorHandle, rule: rule.id }, `skipped: ${err.reason}`);
        return;
      }
      const finishedAt = new Date();
      const message = (err as Error).message;
      status.failed(message);
      status.tweetOutcome(tweet.id, "failed", { detail: message });
      log.error({ err: message, id: tweet.id, rule: rule.id }, "launch failed");
      app.store.recordLaunch({
        tweetId: tweet.id,
        tweetUrl: tweet.url,
        handle: tweet.authorHandle,
        ruleId: rule.id,
        pairSymbol: failedPair(err, rule).symbol,
        name: "",
        ticker: "",
        dryRun: mode !== "live",
        txHash: null,
        tokenAddress: null,
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        elapsedMs: finishedAt.getTime() - startedAt.getTime(),
        error: message,
      });
    } finally {
      status.launchFinished();
    }
  }

  status.setPhase("running");
  feed.connect();

  // Keep the Privy token warm so a tweet never waits on a refresh.
  const privyTimer = setInterval(() => {
    app.privy.getAccessToken().catch((err: Error) => log.warn({ err: err.message }, "privy keep-warm failed"));
  }, 10 * 60_000);
  // A refused live grant is tried again until it is held or no longer wanted.
  const liveRetryTimer = setInterval(() => void retryLive(), LIVE_RETRY_MS);

  // ---- shutdown: finish what is in flight (bounded), flush, withdraw from the registry ----
  let stopping = false;
  async function stop(reason: string, drainTimeoutMs = DEFAULT_DRAIN_MS): Promise<void> {
    if (stopping) return;
    stopping = true;
    status.setPhase("stopping");
    log.info({ reason, inFlight: status.inFlight, drainTimeoutMs }, "shutting down");
    clearInterval(privyTimer);
    clearInterval(liveRetryTimer);
    clearInterval(trackingTimer);
    settingsWatch.stop();
    rulesWatch.stop();
    feed.disconnect();
    const deadline = Date.now() + drainTimeoutMs;
    while (status.inFlight > 0 && Date.now() < deadline) await sleep(250);
    if (status.inFlight > 0) log.warn({ inFlight: status.inFlight }, "in-flight launches did not finish in time");
    await app.store.flush();
    await revokeLive();
    await heartbeat.stop();
    process.exit(0);
  }
  process.on("SIGINT", () => void stop("SIGINT"));
  process.on("SIGTERM", () => void stop("SIGTERM"));
}

main().catch((err: Error) => {
  console.error(err);
  process.exit(1);
});
