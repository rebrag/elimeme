import { resolve } from "node:path";
import { formatEther, parseEther } from "viem";
import { loadEnv, type Env } from "./config/env.js";
import { loadPairs, pairChoices } from "./config/pairs.js";
import { loadRules, type RulesConfig } from "./config/rules.js";
import { ensureRulesFile, resolveRulesFile } from "./config/rules-file.js";
import {
  effectiveImageMode,
  readSettings,
  resolveSettings,
  seedsFromEnv,
  type SettingsRead,
} from "./config/settings.js";
import { resolveVersion } from "./config/version.js";
import type { BotMode, CheckResult, Settings, SettingsSeeds, VersionInfo } from "./dashboard/types.js";
import { logger } from "./logger.js";
import { createClients } from "./long/chain.js";
import { LongApi } from "./long/api.js";
import { logPacerHolds } from "./long/pacer.js";
import { PrivySession } from "./long/privy.js";
import { LaunchFactory } from "./long/factory.js";
import { Launcher } from "./long/launch.js";
import { Brain } from "./brain/claude.js";
import { ImageService } from "./brain/images.js";
import { GmgnLogoFinder, GMGN_SEARCH_URL } from "./brain/reuse.js";
import { SyndicationParentFetcher } from "./feed/parent.js";
import { SpendLedger, spendFile } from "./store/spend.js";
import { StateStore } from "./store/state.js";
import { Guard } from "./guard/limits.js";
import { KNOWN_ASSET_ADDRESS, LAUNCH_FACTORY_ADDRESS, LONG_API_URL } from "./long/constants.js";

export type { CheckResult };

/** The runtime settings in force, replaced as a whole when settings.json changes. */
export interface SettingsState {
  current: Settings;
  /** Why the file on disk could not be applied, if the current settings predate it. */
  error: string | null;
}

export interface App {
  env: Env;
  /** The wallet's rules file (or the RULES_FILE override), absolute. */
  rulesFile: string;
  /** Replaceable: the bot swaps in a freshly loaded rules file while running. */
  rules: RulesConfig;
  settings: SettingsState;
  seeds: SettingsSeeds;
  version: VersionInfo;
  /**
   * Whether sending transactions has been granted for this process: LIVE=true in the environment plus, in the
   * bot, the wallet lock and passing checks. Scripts inherit LIVE; the bot starts false and earns it.
   */
  liveGranted: boolean;
  /** The mode launches run with right now: the requested mode, with "live" demoted to "dry-run" until granted. */
  effectiveMode(): BotMode;
  clients: ReturnType<typeof createClients>;
  api: LongApi;
  privy: PrivySession;
  factory: LaunchFactory;
  brain: Brain;
  images: ImageService;
  reuse: GmgnLogoFinder;
  store: StateStore;
  /** Books every paid API call (Claude, the image model) and how each launch ended, in STATE_DIR/spend.jsonl. */
  spend: SpendLedger;
  guard: Guard;
  launcher: Launcher;
  log: typeof logger;
}

export interface BuildOptions {
  /** Initial grant; defaults to LIVE from the environment (what scripts expect). */
  liveGranted?: boolean;
  /** Who the spend ledger credits this process's calls to: "bot", or the script's name. */
  spendSource?: string;
}

export async function buildApp(opts: BuildOptions = {}): Promise<App> {
  const env = loadEnv();
  const log = logger;
  const seeds = seedsFromEnv(env);
  let read: SettingsRead;
  let settingsError: string | null = null;
  try {
    read = await readSettings(env.STATE_DIR, seeds);
  } catch (err) {
    settingsError = (err as Error).message;
    log.warn(
      { err: settingsError, file: resolve(env.STATE_DIR, "settings.json") },
      "settings.json unreadable; using env",
    );
    read = { settings: resolveSettings({}, seeds), exists: false, mtimeMs: null };
  }
  const settings: SettingsState = { current: read.settings, error: settingsError };
  const rulesFile = resolveRulesFile(env);
  const seeded = await ensureRulesFile(rulesFile);
  if (seeded !== "existing") log.info({ file: rulesFile, from: seeded }, "rules file created for this wallet");
  const [rulesLoaded, pairs] = await Promise.all([loadRules(rulesFile), loadPairs()]);
  let rules = rulesLoaded;
  const clients = createClients(env.HOT_WALLET_PRIVATE_KEY, env.ROBINHOOD_RPC_URL);
  const api = new LongApi();
  logPacerHolds(log);
  const privy = new PrivySession(clients.account, env.CACHE_DIR, log);
  await privy.loadCache();
  const factory = new LaunchFactory(clients.publicClient);
  const spend = new SpendLedger(spendFile(env.STATE_DIR), opts.spendSource ?? "script", log);
  const brain = new Brain(env.ANTHROPIC_API_KEY, () => settings.current.claudeModel, spend);
  const images = new ImageService(
    env.CACHE_DIR,
    log,
    env.OPENAI_API_KEY,
    () => settings.current.imageModel,
    fetch,
    spend,
  );
  const reuse = new GmgnLogoFinder(
    env.CACHE_DIR,
    log,
    () => settings.current.reuseMinAthMcap,
    () => settings.current.reuseImageTimeoutMs,
  );
  const store = new StateStore(env.STATE_DIR);
  await store.load();
  const guard = new Guard(
    () => ({
      cooldownMinutes: rules.defaults.cooldownMinutes,
      ruleCooldownMinutes: rules.defaults.ruleCooldownMinutes,
      maxPerHour: rules.defaults.maxPerHour,
      maxPerDay: rules.defaults.maxPerDay,
    }),
    store,
  );

  const app: App = {
    env,
    rulesFile,
    get rules() {
      return rules;
    },
    set rules(next: RulesConfig) {
      rules = next;
    },
    settings,
    seeds,
    version: resolveVersion(),
    liveGranted: opts.liveGranted ?? env.LIVE,
    effectiveMode() {
      const mode = settings.current.mode;
      if (mode !== "live") return mode;
      return env.LIVE && this.liveGranted ? "live" : "dry-run";
    },
    clients,
    api,
    privy,
    factory,
    brain,
    images,
    reuse,
    store,
    spend,
    guard,
    launcher: undefined as unknown as Launcher,
    log,
  };
  app.launcher = new Launcher({
    clients,
    api,
    privy,
    factory,
    brain,
    images,
    reuse,
    parents: new SyndicationParentFetcher(log),
    log,
    settings: () => ({
      live: app.effectiveMode() === "live",
      pairSource: settings.current.pairSource,
      tickerSource: settings.current.tickerSource,
      nameSource: settings.current.nameSource,
      imageSource: settings.current.imageSource,
      reuseMissPolicy: settings.current.reuseMissPolicy,
      liveImageTimeoutMs: settings.current.liveImageTimeoutMs,
      generateImageTimeoutMs: settings.current.generateImageTimeoutMs,
    }),
    pairChoices: pairChoices(pairs),
  });
  return app;
}

export interface CheckOptions {
  requirePrivy: boolean;
  /** Judge the wallet balance as a live bot would; defaults to LIVE from the environment. */
  live?: boolean;
}

/** Startup checklist. Returns results; caller decides whether to abort. */
export async function runChecks(app: App, opts: CheckOptions): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const push = (name: string, ok: boolean, detail: string) => out.push({ name, ok, detail });
  const live = opts.live ?? app.env.LIVE;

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
    const ok = !live || wei >= min;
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
    const { status, indexed, challenged } = await app.api.getAsset(KNOWN_ASSET_ADDRESS);
    push(
      "long-api",
      status === 200 && indexed,
      `GET ${LONG_API_URL}/assets/<$REUNIFY> -> ${status}, indexed=${indexed}${challenged ? " (Cloudflare rate limit; this process is holding off)" : ""}`,
    );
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

  // Image readiness is judged on the modes actually in force, i.e. after the global override.
  const { imageSource, reuseMissPolicy } = app.settings.current;
  const modeOf = (r: (typeof app.rules.rules)[number]) => effectiveImageMode(r, imageSource);
  const skipOnMiss = imageSource === "reuse" && reuseMissPolicy === "skip";
  const missingImages: string[] = [];
  if (!skipOnMiss) {
    for (const r of app.rules.rules) {
      if (r.keyword && !(await app.images.cached(r.keyword)) && !r.fallbackImage) missingImages.push(r.id);
    }
  }
  const generating = app.rules.rules.filter((r) => modeOf(r) === "generate").map((r) => r.id);
  const reusing = app.rules.rules.filter((r) => modeOf(r) === "reuse").map((r) => r.id);
  const problems: string[] = [];
  if (missingImages.length > 0) {
    problems.push(
      `no cached image for: ${missingImages.join(", ")} (run \`npm run pregenerate\`${app.images.canGenerate ? "" : "; OPENAI_API_KEY missing"})`,
    );
  }
  if (generating.length > 0 && !app.images.canGenerate) {
    problems.push(`OPENAI_API_KEY missing but these rules generate a fresh image per tweet: ${generating.join(", ")}`);
  }
  const summary =
    imageSource === "rules"
      ? `all rule images cached${generating.length > 0 ? `; fresh image per tweet for: ${generating.join(", ")}` : ""}${reusing.length > 0 ? `; logo reused from gmgn for: ${reusing.join(", ")}` : ""}`
      : `global image source "${imageSource}" overrides every rule${skipOnMiss ? "; launches without a gmgn logo are skipped" : ""}`;
  push(
    "images",
    (missingImages.length === 0 || app.images.canGenerate) && (generating.length === 0 || app.images.canGenerate),
    problems.length > 0 ? problems.join("; ") : summary,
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
