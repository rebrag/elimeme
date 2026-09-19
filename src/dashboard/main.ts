/**
 * Local dashboard: balance, creator-fee income, gas costs and per-token cards, plus fee claiming and selling
 * holdings for ETH from the hot wallet.
 * Binds 127.0.0.1 only; the private key never leaves this process.
 *   npm run dashboard          build the UI, then serve it at http://127.0.0.1:4780
 *   npm run dashboard:api      API only (pair with `npm run dashboard:web` for hot reload)
 */
import { serve } from "@hono/node-server";
import { loadEnv } from "../config/env.js";
import { loadPairs } from "../config/pairs.js";
import { SyndicationParentFetcher } from "../feed/parent.js";
import { logger } from "../logger.js";
import { LongApi } from "../long/api.js";
import { createClients } from "../long/chain.js";
import { ClaimService } from "./claims.js";
import { EthUsdSource } from "./prices.js";
import { createDashboardApp } from "./server.js";
import { PortfolioService } from "./service.js";
import { DashboardStore } from "./store.js";
import { SwapService } from "./swaps.js";
import { TxQueue } from "./txqueue.js";

async function main(): Promise<void> {
  const env = loadEnv();
  const log = logger.child({ mod: "dashboard" });
  const clients = createClients(env.HOT_WALLET_PRIVATE_KEY, env.ROBINHOOD_RPC_URL);
  const api = new LongApi();
  const store = new DashboardStore(env.STATE_DIR);
  await store.load();
  const pairs = await loadPairs();
  const prices = new EthUsdSource(store, log);
  const wallet = clients.account.address;
  const portfolio = new PortfolioService({
    publicClient: clients.publicClient,
    wallet,
    api,
    stateDir: env.STATE_DIR,
    store,
    prices,
    pairs,
    tweets: new SyndicationParentFetcher(log),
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
  const port = env.DASHBOARD_PORT;
  const app = createDashboardApp({
    portfolio,
    claims,
    swaps,
    refreshFees: (token) => api.refreshBuilderFees(token, wallet),
    wallet,
    staticDir: env.DASHBOARD_STATIC_DIR,
    allowedOrigins: [
      `http://127.0.0.1:${port}`,
      `http://localhost:${port}`,
      "http://127.0.0.1:5173",
      "http://localhost:5173",
    ],
    log,
  });

  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, (info) => {
    log.info({ wallet, stateDir: env.STATE_DIR }, `dashboard listening on http://127.0.0.1:${info.port}`);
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
