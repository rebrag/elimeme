import "dotenv/config";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { Hex } from "viem";
import { DECISION_DEFAULTS, IMAGE_SOURCES, NAME_SOURCES, PAIR_SOURCES, TICKER_SOURCES } from "./decisions.js";
import { resolveDashboardPorts, type DashboardPorts } from "./ports.js";

const hexKey = /^0x[0-9a-fA-F]{64}$/;

const EnvSchema = z.object({
  LIVE: z
    .string()
    .default("false")
    .transform((v) => v.trim().toLowerCase() === "true"),
  HOT_WALLET_PRIVATE_KEY: z
    .string()
    .regex(hexKey, "HOT_WALLET_PRIVATE_KEY must be a 0x-prefixed 32-byte hex string")
    .refine(
      (v) => !/^0x0+$/.test(v),
      "HOT_WALLET_PRIVATE_KEY is still the placeholder; run `npm run gen-wallet` and paste the key",
    )
    .transform((v) => v as Hex),
  ANTHROPIC_API_KEY: z.string().min(1),
  OPENAI_API_KEY: z.string().min(1).optional(),
  /** Required only by the live feed (npm run dev); check/dry-launch/pregenerate work without it. */
  J7_JWT: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  /** Regional socket host; the app connects to nyc (eu/lax/sgp return 404 for the feed socket). */
  J7_SOCKET_URL: z.string().url().default("https://nyc.j7tracker.io"),
  /** The web app's HTTP API, used to read and extend the accounts the feed carries (see feed/j7accounts.ts). */
  J7_API_URL: z.string().url().default("https://core.j7tracker.io"),
  ROBINHOOD_RPC_URL: z.string().url().default("https://rpc.mainnet.chain.robinhood.com"),
  MIN_ETH_BALANCE: z
    .string()
    .default("0.002")
    .transform((v) => Number(v))
    .pipe(z.number().nonnegative()),
  /**
   * Overrides where the rules live (scratch dry-runs, tests). Unset, they are the hot wallet's own file under
   * ELIMEME_HOME/accounts/<address>/rules.yaml; see config/rules-file.ts.
   */
  RULES_FILE: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  STATE_DIR: z.string().default("state"),
  CACHE_DIR: z.string().default("cache"),
  LOG_LEVEL: z.string().default("info"),
  CLAUDE_MODEL: z.string().default("claude-sonnet-5"),
  IMAGE_MODEL: z.string().default("gpt-image-1"),
  LIVE_IMAGE_TIMEOUT_MS: z
    .string()
    .default("12000")
    .transform((v) => Number(v))
    .pipe(z.number().int().positive()),
  /** Cap for the fresh per-tweet picture on `image: generate` rules (gpt-image-1 needs ~15s at medium quality). */
  IMAGE_GENERATE_TIMEOUT_MS: z
    .string()
    .default("40000")
    .transform((v) => Number(v))
    .pipe(z.number().int().positive()),
  /** Minimum all-time-high market cap (USD) an existing gmgn coin needs before `image: reuse` copies its logo. */
  REUSE_MIN_ATH_MCAP: z
    .string()
    .default("25000")
    .transform((v) => Number(v))
    .pipe(z.number().nonnegative()),
  /** One budget for the gmgn search plus the logo download on `image: reuse` rules (about 300ms + 200ms). */
  REUSE_IMAGE_TIMEOUT_MS: z
    .string()
    .default("5000")
    .transform((v) => Number(v))
    .pipe(z.number().int().positive()),
  /** Built React app served by the dashboard server; relative to the working directory like STATE_DIR. */
  DASHBOARD_STATIC_DIR: z.string().default("web/dist"),
  /**
   * Seeds for STATE_DIR/settings.json when it does not exist yet (the file wins afterwards): which version decides
   * the pair, the ticker and the name (see config/decisions.ts), the global image policy, and what to do when the
   * gmgn.ai search comes up empty. The image default is the "logos from gmgn only" experiment; set
   * IMAGE_SOURCE=rules to seed the per-rule behaviour instead.
   */
  PAIR_SOURCE: z.enum(PAIR_SOURCES).default(DECISION_DEFAULTS.pair),
  TICKER_SOURCE: z.enum(TICKER_SOURCES).default(DECISION_DEFAULTS.ticker),
  NAME_SOURCE: z.enum(NAME_SOURCES).default(DECISION_DEFAULTS.name),
  IMAGE_SOURCE: z.enum(IMAGE_SOURCES).default("reuse"),
  REUSE_MISS_POLICY: z.enum(["skip", "fallback"]).default("skip"),
  /** Machine-wide home for the bot instance registry and the live-wallet lock, shared by every checkout. */
  ELIMEME_HOME: z.string().default(join(homedir(), ".elimeme")),
  /** Set by the dashboard on the bot it spawns, so the start can be matched to the process that appears. */
  ELIMEME_LAUNCH_ID: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  /** Where the dashboard pointed the bot's stdout/stderr, reported back so the log can be tailed. */
  ELIMEME_LOG_FILE: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
});

export type Env = z.infer<typeof EnvSchema> & {
  /** Local dashboard ports (PORT, DASHBOARD_PORT, DASHBOARD_WEB_PORT, or per-worktree defaults); see ports.ts. */
  ports: DashboardPorts;
};

let cached: Env | undefined;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  if (cached) return cached;
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment:\n${issues}`);
  }
  cached = { ...parsed.data, ports: resolveDashboardPorts(source) };
  return cached;
}

/** Test helper: clear the memoized env. */
export function resetEnvCache(): void {
  cached = undefined;
}
