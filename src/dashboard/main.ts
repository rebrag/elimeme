/**
 * Local dashboard: balance, creator-fee income, gas costs and per-token cards, plus fee claiming and selling
 * holdings for ETH from the hot wallet.
 * Binds 127.0.0.1 only; the private key never leaves this process.
 *   npm run dashboard          build the UI, then serve it at http://127.0.0.1:4780
 *   npm run dashboard:api      API only (pair with `npm run dashboard:web` for hot reload)
 * From a linked git worktree the ports shift by a per-worktree offset so two dashboards never collide; PORT or
 * DASHBOARD_PORT still override (see src/config/ports.ts).
 */
import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { Brain } from "../brain/claude.js";
import { ImageService } from "../brain/images.js";
import { GmgnLogoFinder } from "../brain/reuse.js";
import { loadEnv } from "../config/env.js";
import { readSettings, seedsFromEnv } from "../config/settings.js";
import { formatVersion, resolveVersion } from "../config/version.js";
import { loopbackOrigins } from "../config/ports.js";
import { loadPairs } from "../config/pairs.js";
import { ensureRulesFile, resolveRulesFile } from "../config/rules-file.js";
import { SyndicationParentFetcher } from "../feed/parent.js";
import { FxProfileFetcher } from "../feed/profile.js";
import { logger } from "../logger.js";
import { LongApi } from "../long/api.js";
import { LaunchFactory } from "../long/factory.js";
import { logPacerHolds } from "../long/pacer.js";
import { PrivySession } from "../long/privy.js";
import { createClients } from "../long/chain.js";
import { BotService } from "./bots.js";
import { ChainLaunchScanner } from "./chain-launches.js";
import { ClaimService } from "./claims.js";
import { DeployService } from "./deploy.js";
import { FeedService } from "./feed.js";
import { FeedStore } from "./feed-store.js";
import { TokenImageProxy } from "./images.js";
import { EthUsdSource } from "./prices.js";
import { createDashboardApp } from "./server.js";
import { PortfolioService } from "./service.js";
import { SpendReader } from "./spend.js";
import { DashboardStore } from "./store.js";
import { SpendLedger, spendFile } from "../store/spend.js";
import { SwapService } from "./swaps.js";
import { ProfileService } from "./profiles.js";
import { TweetService } from "./tweets.js";
import { TxQueue } from "./txqueue.js";

async function main(): Promise<void> {
  const env = loadEnv();
  const log = logger.child({ mod: "dashboard" });
  const clients = createClients(env.HOT_WALLET_PRIVATE_KEY, env.ROBINHOOD_RPC_URL);
  const api = new LongApi();
  logPacerHolds(log);
  const store = new DashboardStore(env.STATE_DIR);
  await store.load();
  const pairs = await loadPairs();
  // The rules belong to the wallet, so the dashboard edits the same file as every bot using this key.
  const rulesFile = resolveRulesFile(env);
  const seeded = await ensureRulesFile(rulesFile);
  if (seeded !== "existing") log.info({ file: rulesFile, from: seeded }, "rules file created for this wallet");
  const prices = new EthUsdSource(store, log);
  const wallet = clients.account.address;
  const chainLaunches = new ChainLaunchScanner({
    publicClient: clients.publicClient,
    wallet,
    store,
    pairs,
    log: log.child({ mod: "chain-launches" }),
  });
  const spend = new SpendReader(spendFile(resolve(env.STATE_DIR)));
  const profiles = new ProfileService({ store, fetcher: new FxProfileFetcher(log), log });
  const tweets = new TweetService({ store, fetcher: new SyndicationParentFetcher(log), profiles, log });
  const portfolio = new PortfolioService({
    publicClient: clients.publicClient,
    wallet,
    api,
    stateDir: env.STATE_DIR,
    store,
    prices,
    pairs,
    tweets,
    chainLaunches,
    spend,
    log,
  });
  const queue = new TxQueue();
  const claims = new ClaimService({
    publicClient: clients.publicClient,
    walletClient: clients.walletClient,
    account: clients.account,
    api,
    store,
    portfolio,
    log,
    queue,
  });
  const swaps = new SwapService({
    publicClient: clients.publicClient,
    walletClient: clients.walletClient,
    account: clients.account,
    api,
    store,
    portfolio,
    log,
    queue,
  });
  const { api: port, web: webPort, worktree } = env.ports;
  const version = resolveVersion();
  const bots = new BotService({
    home: env.ELIMEME_HOME,
    cwd: process.cwd(),
    stateDir: resolve(env.STATE_DIR),
    rulesFile,
    cacheDir: resolve(env.CACHE_DIR),
    version,
    envLive: env.LIVE,
    log: log.child({ mod: "bots" }),
  });
  const images = new TokenImageProxy({ cacheDir: resolve(env.CACHE_DIR), log: log.child({ mod: "images" }) });

  // Manual deploys need what the bot has: the long.xyz session, the factory, the namer, the image model, gmgn.
  // The models and timeouts follow settings.json, re-read before each paid call.
  const seeds = seedsFromEnv(env);
  const stateDir = resolve(env.STATE_DIR);
  let current = (await readSettings(stateDir, seeds)).settings;
  const settings = async () => (current = (await readSettings(stateDir, seeds)).settings);
  const privy = new PrivySession(clients.account, env.CACHE_DIR, log);
  await privy.loadCache();
  const spendLedger = new SpendLedger(spendFile(stateDir), "dashboard", log);
  // The dashboard's own socket to j7tracker: the Feed panel works whether or not a bot runs.
  const feed = new FeedService({
    jwt: env.J7_JWT,
    url: env.J7_SOCKET_URL,
    path: process.env["J7_SOCKET_PATH"],
    store: new FeedStore(stateDir),
    log: log.child({ mod: "feed" }),
  });
  const deploy = new DeployService({
    clients,
    api,
    privy,
    factory: new LaunchFactory(clients.publicClient),
    brain: new Brain(env.ANTHROPIC_API_KEY, () => current.claudeModel, spendLedger),
    images: new ImageService(env.CACHE_DIR, log, env.OPENAI_API_KEY, () => current.imageModel, fetch, spendLedger),
    reuse: new GmgnLogoFinder(
      env.CACHE_DIR,
      log,
      () => current.reuseMinAthMcap,
      () => current.reuseImageTimeoutMs,
    ),
    tweets,
    feed,
    store,
    portfolio,
    chainLaunches,
    spend: spendLedger,
    pairs,
    cacheDir: resolve(env.CACHE_DIR),
    envLive: env.LIVE,
    queue,
    settings,
    liveBots: async () =>
      (await bots.overview()).instances
        .filter((i) => i.wallet.toLowerCase() === wallet.toLowerCase() && i.effectiveMode === "live" && !i.stale)
        .map((i) => ({ pid: i.pid, inFlight: i.inFlight })),
    log: log.child({ mod: "deploy" }),
  });

  const app = createDashboardApp({
    portfolio,
    claims,
    swaps,
    bots,
    images,
    spend,
    tweets,
    feed,
    deploy,
    settings: {
      stateDir,
      seeds,
      envLive: env.LIVE,
      canGenerate: env.OPENAI_API_KEY !== undefined,
    },
    rules: { file: rulesFile, pairs },
    refreshFees: (token) => api.refreshBuilderFees(token, wallet),
    wallet,
    staticDir: env.DASHBOARD_STATIC_DIR,
    allowedOrigins: loopbackOrigins(env.ports),
    log,
  });

  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, (info) => {
    log.info(
      { wallet, stateDir: env.STATE_DIR, worktree, webPort, version: formatVersion(version), envLive: env.LIVE },
      `dashboard listening on http://127.0.0.1:${info.port}`,
    );
    feed.start().catch((err: Error) => log.error({ err: err.message }, "feed could not start"));
  });
  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      log.error(
        { port },
        "port already in use (another dashboard, maybe from a different worktree?); set DASHBOARD_PORT to pick another",
      );
    } else {
      log.error({ err }, "dashboard server error");
    }
    process.exit(1);
  });

  const shutdown = async (signal: string) => {
    log.info({ signal }, "dashboard shutting down");
    server.close();
    await Promise.all([store.flush(), spendLedger.flush(), feed.stop()]);
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err: Error) => {
  console.error(err);
  process.exit(1);
});
