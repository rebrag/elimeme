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
import { loadEnv } from "../config/env.js";
import { seedsFromEnv } from "../config/settings.js";
import { formatVersion, resolveVersion } from "../config/version.js";
import { loopbackOrigins } from "../config/ports.js";
import { loadPairs } from "../config/pairs.js";
import { ensureRulesFile, resolveRulesFile } from "../config/rules-file.js";
import { SyndicationParentFetcher } from "../feed/parent.js";
import { logger } from "../logger.js";
import { LongApi } from "../long/api.js";
import { logPacerHolds } from "../long/pacer.js";
import { createClients } from "../long/chain.js";
import { BotService } from "./bots.js";
import { ChainLaunchScanner } from "./chain-launches.js";
import { ClaimService } from "./claims.js";
import { TokenImageProxy } from "./images.js";
import { EthUsdSource } from "./prices.js";
import { createDashboardApp } from "./server.js";
import { PortfolioService } from "./service.js";
import { SpendReader } from "./spend.js";
import { DashboardStore } from "./store.js";
import { spendFile } from "../store/spend.js";
import { SwapService } from "./swaps.js";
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
  const portfolio = new PortfolioService({
    publicClient: clients.publicClient,
    wallet,
    api,
    stateDir: env.STATE_DIR,
    store,
    prices,
    pairs,
    tweets: new SyndicationParentFetcher(log),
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
  const app = createDashboardApp({
    portfolio,
    claims,
    swaps,
    bots,
    images,
    spend,
    settings: {
      stateDir: resolve(env.STATE_DIR),
      seeds: seedsFromEnv(env),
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
    await store.flush();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err: Error) => {
  console.error(err);
  process.exit(1);
});
