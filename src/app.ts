import { formatEther, parseEther } from "viem";
import { loadEnv, type Env } from "./config/env.js";
import { loadRules, type RulesConfig } from "./config/rules.js";
import { logger } from "./logger.js";
import { createClients } from "./long/chain.js";
import { LongApi } from "./long/api.js";
import { PrivySession } from "./long/privy.js";
import { LaunchFactory } from "./long/factory.js";
import { Launcher } from "./long/launch.js";
import { Brain } from "./brain/claude.js";
import { ImageService } from "./brain/images.js";
import { GmgnLogoFinder, GMGN_SEARCH_URL } from "./brain/reuse.js";
import { SyndicationParentFetcher } from "./feed/parent.js";
import { StateStore } from "./store/state.js";
import { Guard } from "./guard/limits.js";
import { KNOWN_ASSET_ADDRESS, LAUNCH_FACTORY_ADDRESS, LONG_API_URL } from "./long/constants.js";

export interface App {
  env: Env;
  rules: RulesConfig;
  clients: ReturnType<typeof createClients>;
  api: LongApi;
  privy: PrivySession;
  factory: LaunchFactory;
  brain: Brain;
  images: ImageService;
  reuse: GmgnLogoFinder;
  store: StateStore;
  guard: Guard;
  launcher: Launcher;
  log: typeof logger;
}

export async function buildApp(): Promise<App> {
  const env = loadEnv();
  const log = logger;
  const rules = await loadRules(env.RULES_FILE);
  const clients = createClients(env.HOT_WALLET_PRIVATE_KEY, env.ROBINHOOD_RPC_URL);
  const api = new LongApi();
  const privy = new PrivySession(clients.account, env.CACHE_DIR, log);
  await privy.loadCache();
  const factory = new LaunchFactory(clients.publicClient);
  const brain = new Brain(env.ANTHROPIC_API_KEY, env.CLAUDE_MODEL);
  const images = new ImageService(env.CACHE_DIR, log, env.OPENAI_API_KEY, env.IMAGE_MODEL);
  const reuse = new GmgnLogoFinder(env.CACHE_DIR, log, env.REUSE_MIN_ATH_MCAP, env.REUSE_IMAGE_TIMEOUT_MS);
  const store = new StateStore(env.STATE_DIR);
  await store.load();
  const guard = new Guard(
    {
      live: env.LIVE,
      cooldownMinutes: rules.defaults.cooldownMinutes,
      ruleCooldownMinutes: rules.defaults.ruleCooldownMinutes,
      maxPerHour: rules.defaults.maxPerHour,
      maxPerDay: rules.defaults.maxPerDay,
    },
    store,
  );
  const launcher = new Launcher({
    clients,
    api,
    privy,
    factory,
    brain,
    images,
    reuse,
    parents: new SyndicationParentFetcher(log),
    log,
    live: env.LIVE,
    liveImageTimeoutMs: env.LIVE_IMAGE_TIMEOUT_MS,
    generateImageTimeoutMs: env.IMAGE_GENERATE_TIMEOUT_MS,
  });
  return { env, rules, clients, api, privy, factory, brain, images, reuse, store, guard, launcher, log };
}

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

/** Startup checklist. Returns results; caller decides whether to abort. */
export async function runChecks(app: App, opts: { requirePrivy: boolean }): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const push = (name: string, ok: boolean, detail: string) => out.push({ name, ok, detail });

  push(
    "rules",
    true,
    `${app.rules.rules.length} rule(s): ${app.rules.rules.map((r) => `${r.id}->${r.pair.symbol}`).join(", ")}`,
  );

  try {
    const [chainId, block] = await Promise.all([
      app.clients.publicClient.getChainId(),
      app.clients.publicClient.getBlockNumber(),
    ]);
    push("rpc", chainId === 4663, `chain ${chainId} block ${block}`);
  } catch (err) {
    push("rpc", false, (err as Error).message);
  }

  try {
    const wei = await app.clients.publicClient.getBalance({ address: app.clients.account.address });
    const min = parseEther(String(app.env.MIN_ETH_BALANCE));
    const ok = !app.env.LIVE || wei >= min;
    push(
      "wallet",
      ok,
      `${app.clients.account.address} balance ${formatEther(wei)} ETH (min ${app.env.MIN_ETH_BALANCE})`,
    );
  } catch (err) {
    push("wallet", false, (err as Error).message);
  }

  try {
    const avail = await app.factory.availability(["ZZZZZZZZZZZZZZQ"]);
    push("factory", avail.size === 1, `isTickerAvailable reachable at ${LAUNCH_FACTORY_ADDRESS}`);
  } catch (err) {
    push("factory", false, (err as Error).message);
  }

  try {
    const { status, indexed } = await app.api.getAsset(KNOWN_ASSET_ADDRESS);
    push("long-api", status === 200 && indexed, `GET ${LONG_API_URL}/assets/<$AI> -> ${status}, indexed=${indexed}`);
  } catch (err) {
    push("long-api", false, (err as Error).message);
  }

  if (opts.requirePrivy) {
    try {
      const token = await app.privy.getAccessToken();
      push("privy", token.length > 0, "access token ok");
    } catch (err) {
      push("privy", false, (err as Error).message);
    }
  }

  const missingImages: string[] = [];
  for (const r of app.rules.rules) {
    if (r.keyword && !(await app.images.cached(r.keyword)) && !r.fallbackImage) missingImages.push(r.id);
  }
  const generating = app.rules.rules.filter((r) => r.image === "generate").map((r) => r.id);
  const reusing = app.rules.rules.filter((r) => r.image === "reuse").map((r) => r.id);
  const problems: string[] = [];
  if (missingImages.length > 0) {
    problems.push(
      `no cached image for: ${missingImages.join(", ")} (run \`npm run pregenerate\`${app.images.canGenerate ? "" : "; OPENAI_API_KEY missing"})`,
    );
  }
  if (generating.length > 0 && !app.images.canGenerate) {
    problems.push(`OPENAI_API_KEY missing but these rules generate a fresh image per tweet: ${generating.join(", ")}`);
  }
  push(
    "images",
    (missingImages.length === 0 || app.images.canGenerate) && (generating.length === 0 || app.images.canGenerate),
    problems.length > 0
      ? problems.join("; ")
      : `all rule images cached${generating.length > 0 ? `; fresh image per tweet for: ${generating.join(", ")}` : ""}${reusing.length > 0 ? `; logo reused from gmgn for: ${reusing.join(", ")}` : ""}`,
  );

  if (reusing.length > 0) {
    try {
      const coins = await app.reuse.search("bitcoin");
      push("gmgn", coins.length > 0, `GET ${GMGN_SEARCH_URL} -> ${coins.length} coins`);
    } catch (err) {
      push("gmgn", false, (err as Error).message);
    }
  }

  return out;
}
