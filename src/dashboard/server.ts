import { existsSync } from "node:fs";
import { join } from "node:path";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Address } from "viem";
import { z } from "zod";
import type { Pair } from "../config/pairs.js";
import {
  readSettings,
  SettingsConflict,
  settingsFile,
  SettingsPatchSchema,
  writeSettings,
} from "../config/settings.js";
import type { Logger } from "../logger.js";
import { LongApiError } from "../long/api.js";
import { ROBINHOOD_CHAIN_ID } from "../long/constants.js";
import { PrivyAuthError } from "../long/privy.js";
import { BotError, type BotService } from "./bots.js";
import { ClaimError, type ClaimService } from "./claims.js";
import { DeployError, type DeployService } from "./deploy.js";
import type { FeedService } from "./feed.js";
import { ImageError, type TokenImageProxy } from "./images.js";
import { applyRulesEdit, inspectRules, readRulesFile, RulesError, saveRulesText } from "./rules-edit.js";
import type { PortfolioService } from "./service.js";
import { isSpendRange, SPEND_RANGES, type SpendReader } from "./spend.js";
import { SwapError, type SwapService } from "./swaps.js";
import type { TweetService } from "./tweets.js";
import type { ApiError, HealthView, RulesEdit, RulesView, SettingsSeeds, SettingsView, SwapRequest } from "./types.js";

/** Browsers cannot add this header from a plain form or cross-site request, which is what keeps claims local. */
export const REQUEST_HEADER = "x-requested-with";
export const REQUEST_HEADER_VALUE = "elimeme-dashboard";

export interface SettingsDeps {
  /** The state directory whose settings.json this dashboard edits. */
  stateDir: string;
  seeds: SettingsSeeds;
  /** LIVE from this dashboard's environment; the live mode cannot be requested when it is off. */
  envLive: boolean;
  /** Whether an OpenAI key is configured, so the UI can explain why generation would fail. */
  canGenerate: boolean;
}

export type DeployApi = Pick<
  DeployService,
  | "list"
  | "get"
  | "start"
  | "checkTicker"
  | "ideas"
  | "stageUrl"
  | "stageUpload"
  | "stageGenerated"
  | "stageLogos"
  | "image"
>;

export interface RulesDeps {
  /** Absolute path of the rules file this dashboard edits: the wallet's own, or the RULES_FILE override. */
  file: string;
  pairs: Pair[];
}

export interface ServerDeps {
  portfolio: PortfolioService;
  claims: ClaimService;
  swaps: SwapService;
  bots: BotService;
  images: TokenImageProxy;
  /** The API-credit ledger the bot and its scripts write in this state directory. */
  spend: Pick<SpendReader, "view">;
  /** Posts by id, for the previews. */
  tweets: Pick<TweetService, "get">;
  /** The dashboard's own feed, served whole and as a stream of changes. */
  feed: Pick<FeedService, "snapshot" | "subscribe">;
  deploy: DeployApi;
  settings: SettingsDeps;
  rules: RulesDeps;
  /** Also accepts a refresh of the long.xyz fee index; used by the Claim flow's manual refresh. */
  refreshFees: (token: Address) => Promise<unknown>;
  wallet: Address;
  staticDir: string;
  allowedOrigins: string[];
  log: Logger;
}

class BodyError extends Error {
  constructor(
    message: string,
    readonly code: string = "invalid_body",
  ) {
    super(message);
    this.name = "BodyError";
  }
}

/** The body of a swap request; field validation happens in the service so every caller gets the same errors. */
async function swapRequest(body: Promise<unknown>): Promise<SwapRequest> {
  let parsed: unknown;
  try {
    parsed = await body;
  } catch {
    throw new SwapError("Request body must be JSON", 400, "invalid_body");
  }
  if (!parsed || typeof parsed !== "object") throw new SwapError("Request body must be an object", 400, "invalid_body");
  const { token, amount, slippageBps } = parsed as Record<string, unknown>;
  const out: SwapRequest = { token: typeof token === "string" ? token : "" };
  // Anything that is not a string or a number is passed on as an empty string so the service rejects it.
  if (amount !== undefined) {
    out.amount = typeof amount === "string" ? amount : typeof amount === "number" ? String(amount) : "";
  }
  if (slippageBps !== undefined) out.slippageBps = Number(slippageBps);
  return out;
}

/** Parses a JSON body against a schema; failures become 400s with the schema's own message. */
async function parseBody<T>(c: Context, schema: z.ZodType<T>, code = "invalid_body"): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new BodyError("Request body must be JSON", code);
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
    throw new BodyError(issues, code);
  }
  return result.data;
}

/** A tweet id is a snowflake: digits only. */
const TWEET_ID = /^\d{1,25}$/;
/** A post from any platform: X's snowflakes, Instagram shortcodes, YouTube video ids, and the like. */
const POST_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** How often the event stream says something when the feed is quiet, so a proxy never times it out. */
const STREAM_PING_MS = 15_000;
const PidBody = z.object({ pid: z.number().int().positive() });
const StopBody = PidBody.extend({ drainTimeoutMs: z.number().int().positive().max(3_600_000).optional() });
const SettingsBody = z.object({ revision: z.number().int().nonnegative(), patch: SettingsPatchSchema });
const RulesBody = z.object({
  etag: z.string().min(1),
  defaults: z.record(z.string(), z.unknown()).nullable(),
  rules: z.array(z.record(z.string(), z.unknown()).and(z.object({ index: z.number().int().nonnegative().nullable() }))),
});
const RawRulesBody = z.object({ etag: z.string().min(1), raw: z.string() });

const tweetId = z.string().regex(POST_ID, "must be a post id");
const DeployBody = z.object({
  tweetId,
  name: z.string().trim().min(1).max(40),
  ticker: z.string().trim().min(1).max(15),
  pair: z.string().trim().min(1),
  imageId: z.string().uuid(),
  website: z.string().trim().max(200).optional(),
  description: z.string().trim().max(500).optional(),
});
const IdeasBody = z.object({ tweetId, pair: z.string().trim().min(1).optional() });
const ImageUrlBody = z.object({
  url: z.string().url().max(2000),
  source: z.enum(["tweet", "parent", "avatar", "url"]).default("url"),
});
const GenerateBody = z.object({ tweetId, scene: z.string().trim().min(1).max(600), pair: z.string().trim().min(1) });
const LogosBody = z.object({
  tweetId,
  name: z.string().trim().min(1).max(40),
  ticker: z.string().trim().min(1).max(15),
});
/** Uploads are read whole; anything larger than a logo is refused before that. */
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

export function createDashboardApp(d: ServerDeps): Hono {
  const app = new Hono();
  const staticServed = existsSync(join(d.staticDir, "index.html"));
  const allowed = new Set(d.allowedOrigins.map((o) => o.toLowerCase()));

  // Mutating requests must come from the dashboard page itself.
  app.use("/api/*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      const origin = c.req.header("origin");
      if (c.req.header(REQUEST_HEADER) !== REQUEST_HEADER_VALUE || (origin && !allowed.has(origin.toLowerCase()))) {
        return c.json<ApiError>({ error: "Forbidden", code: "forbidden" }, 403);
      }
    }
    await next();
  });

  app.get("/api/health", (c) =>
    c.json<HealthView>({ ok: true, wallet: d.wallet, chainId: ROBINHOOD_CHAIN_ID, staticServed }),
  );

  app.get("/api/portfolio", async (c) => c.json(await d.portfolio.getPortfolio(c.req.query("fresh") === "1")));

  app.get("/api/tokens/:address", async (c) => {
    const token = await d.portfolio.getToken(c.req.param("address"));
    if (!token) return c.json<ApiError>({ error: "Unknown token", code: "unknown_token" }, 404);
    return c.json(token);
  });

  // Logos come through here rather than straight from storage.long.xyz; see TokenImageProxy for why.
  app.get("/api/tokens/:address/image", async (c) => {
    const address = c.req.param("address");
    const source = await d.portfolio.imageSource(address);
    if (!source) return c.json<ApiError>({ error: "Unknown token", code: "unknown_token" }, 404);
    const image = await d.images.get(address, source);
    if (!image) return c.json<ApiError>({ error: "No image", code: "no_image" }, 404);
    c.header("ETag", image.etag);
    c.header("Cache-Control", "private, max-age=3600");
    if (c.req.header("if-none-match") === image.etag) return c.body(null, 304);
    c.header("Content-Type", image.mime);
    return c.body(new Uint8Array(image.bytes));
  });

  app.post("/api/tokens/:address/claim", async (c) => {
    const claim = await d.claims.start(c.req.param("address"));
    return c.json({ claim }, 202);
  });

  app.post("/api/tokens/:address/fees/refresh", async (c) => {
    const launch = await d.portfolio.findLaunch(c.req.param("address"));
    if (!launch) return c.json<ApiError>({ error: "Unknown token", code: "unknown_token" }, 404);
    const token = launch.tokenAddress as Address;
    try {
      await d.refreshFees(token);
    } catch (err) {
      return c.json<ApiError>({ error: `long.xyz refresh failed: ${(err as Error).message}`, code: "upstream" }, 502);
    }
    d.portfolio.invalidate(token);
    const view = await d.portfolio.getToken(token);
    return c.json(view?.fees ?? null);
  });

  app.get("/api/claims", (c) => c.json(d.claims.list()));

  app.get("/api/claims/:id", async (c) => {
    const claim = await d.claims.get(c.req.param("id"));
    if (!claim) return c.json<ApiError>({ error: "Unknown claim", code: "unknown_claim" }, 404);
    return c.json(claim);
  });

  app.get("/api/swaps", async (c) => c.json(await d.swaps.list()));

  app.post("/api/swaps/quote", async (c) => c.json(await d.swaps.quote(await swapRequest(c.req.json()))));

  app.post("/api/swaps", async (c) => {
    const swap = await d.swaps.start(await swapRequest(c.req.json()));
    return c.json({ swap }, 202);
  });

  app.get("/api/swaps/:id", async (c) => {
    const swap = await d.swaps.get(c.req.param("id"));
    if (!swap) return c.json<ApiError>({ error: "Unknown swap", code: "unknown_swap" }, 404);
    return c.json(swap);
  });

  // ---- posts ----

  app.get("/api/tweets/:id", async (c) => {
    const id = c.req.param("id");
    if (!TWEET_ID.test(id)) return c.json<ApiError>({ error: "Bad tweet id", code: "invalid_id" }, 400);
    const tweet = await d.tweets.get(id);
    if (!tweet) return c.json<ApiError>({ error: "Tweet unavailable", code: "tweet_unavailable" }, 404);
    return c.json(tweet);
  });

  // ---- the feed ----

  app.get("/api/feed", (c) => c.json(d.feed.snapshot()));

  // One frame with everything, then every change as it happens; the browser reconnects on its own and gets a
  // fresh snapshot each time, so nothing is replayed.
  app.get("/api/feed/events", (c) => {
    c.header("Cache-Control", "no-cache");
    c.header("X-Accel-Buffering", "no");
    return streamSSE(c, async (stream) => {
      const snapshot = d.feed.snapshot();
      await stream.writeSSE({
        event: "snapshot",
        id: String(snapshot.seq),
        data: JSON.stringify({ seq: snapshot.seq, type: "snapshot", snapshot }),
      });
      let open = true;
      const unsubscribe = d.feed.subscribe((event) => {
        if (!open) return;
        void stream.writeSSE({ event: event.type, id: String(event.seq), data: JSON.stringify(event) }).catch(() => {
          open = false;
        });
      });
      stream.onAbort(() => {
        open = false;
        unsubscribe();
      });
      while (open) {
        await stream.sleep(STREAM_PING_MS);
        if (!open) break;
        await stream.write(": ping\n\n").catch(() => {
          open = false;
        });
      }
      unsubscribe();
    });
  });

  // ---- manual deploy ----

  app.get("/api/deploy", async (c) => c.json(await d.deploy.list()));

  app.post("/api/deploy", async (c) => {
    const body = await parseBody(c, DeployBody, "invalid_deploy");
    const deploy = await d.deploy.start({
      tweetId: body.tweetId,
      name: body.name,
      ticker: body.ticker,
      pair: body.pair,
      imageId: body.imageId,
      ...(body.website !== undefined ? { website: body.website } : {}),
      ...(body.description !== undefined ? { description: body.description } : {}),
    });
    return c.json({ deploy }, 202);
  });

  app.get("/api/deploy/ticker/:ticker", async (c) => c.json(await d.deploy.checkTicker(c.req.param("ticker"))));

  app.post("/api/deploy/ideas", async (c) => {
    const { tweetId: id, pair } = await parseBody(c, IdeasBody);
    return c.json(await d.deploy.ideas(id, pair));
  });

  app.post("/api/deploy/images/url", async (c) => {
    const { url, source } = await parseBody(c, ImageUrlBody);
    return c.json(await d.deploy.stageUrl(url, source));
  });

  app.post("/api/deploy/images/upload", async (c) => {
    let file: unknown;
    try {
      file = (await c.req.parseBody())["file"];
    } catch {
      throw new BodyError("Request body must be multipart form data with a file field");
    }
    if (!(file instanceof File)) throw new BodyError("Send the picture as the form field 'file'");
    if (file.size > MAX_UPLOAD_BYTES) throw new DeployError("The picture is over 8 MB", 422, "bad_image");
    const bytes = new Uint8Array(await file.arrayBuffer());
    return c.json(await d.deploy.stageUpload({ bytes, mime: file.type }));
  });

  app.post("/api/deploy/images/generate", async (c) => {
    const { tweetId: id, scene, pair } = await parseBody(c, GenerateBody);
    return c.json(await d.deploy.stageGenerated(id, scene, pair));
  });

  app.post("/api/deploy/images/logos", async (c) => {
    const { tweetId: id, name, ticker } = await parseBody(c, LogosBody);
    return c.json(await d.deploy.stageLogos(id, name, ticker));
  });

  app.get("/api/deploy/images/:id", async (c) => {
    const image = await d.deploy.image(c.req.param("id"));
    if (!image) return c.json<ApiError>({ error: "Unknown picture", code: "unknown_image" }, 404);
    c.header("ETag", image.etag);
    c.header("Cache-Control", "private, max-age=86400, immutable");
    if (c.req.header("if-none-match") === image.etag) return c.body(null, 304);
    c.header("Content-Type", image.mime);
    return c.body(new Uint8Array(image.bytes));
  });

  app.get("/api/deploy/:id", async (c) => {
    const deploy = await d.deploy.get(c.req.param("id"));
    if (!deploy) return c.json<ApiError>({ error: "Unknown deploy", code: "unknown_deploy" }, 404);
    return c.json(deploy);
  });

  // ---- API credits ----

  app.get("/api/spend", async (c) => {
    const range = c.req.query("range") ?? "7d";
    if (!isSpendRange(range)) {
      return c.json<ApiError>({ error: `range must be one of ${SPEND_RANGES.join(", ")}`, code: "invalid_range" }, 400);
    }
    return c.json(await d.spend.view(range));
  });

  // ---- the bot process ----

  app.get("/api/bot", async (c) => c.json(await d.bots.overview()));

  app.post("/api/bot/start", async (c) => c.json({ instance: await d.bots.start() }, 202));

  app.post("/api/bot/stop", async (c) => {
    const { pid, drainTimeoutMs } = await parseBody(c, StopBody);
    return c.json(await d.bots.stop(pid, drainTimeoutMs), 202);
  });

  app.post("/api/bot/kill", async (c) => {
    const { pid } = await parseBody(c, PidBody);
    await d.bots.kill(pid);
    return c.json({ pid });
  });

  app.post("/api/bot/restart", async (c) => c.json({ instance: await d.bots.restart() }, 202));

  app.delete("/api/bot/instances/:pid", async (c) => {
    const pid = Number(c.req.param("pid"));
    if (!Number.isInteger(pid) || pid <= 0) return c.json<ApiError>({ error: "Bad pid", code: "invalid_body" }, 400);
    await d.bots.forget(pid);
    return c.body(null, 204);
  });

  app.get("/api/bot/log", async (c) => {
    const pidParam = c.req.query("pid");
    const pid = pidParam ? Number(pidParam) : null;
    const lines = Number(c.req.query("lines") ?? 200);
    return c.json(await d.bots.logTail(Number.isInteger(pid) ? pid : null, Number.isFinite(lines) ? lines : 200));
  });

  // ---- settings.json ----

  const settingsView = async (): Promise<SettingsView> => {
    const [read, overview] = await Promise.all([
      readSettings(d.settings.stateDir, d.settings.seeds),
      d.bots.overview(),
    ]);
    const here = overview.here;
    return {
      settings: read.settings,
      file: settingsFile(d.settings.stateDir),
      exists: read.exists,
      env: { live: d.settings.envLive, canGenerate: d.settings.canGenerate },
      applied: here ? { ...here.settings, effectiveMode: here.effectiveMode } : null,
    };
  };

  app.get("/api/settings", async (c) => c.json(await settingsView()));

  app.put("/api/settings", async (c) => {
    const { revision, patch } = await parseBody(c, SettingsBody, "invalid_settings");
    if (patch.mode === "live" && !d.settings.envLive) {
      return c.json<ApiError>(
        {
          error: "LIVE=false in this dashboard's environment; a bot started from here can only dry-run",
          code: "live_disabled",
        },
        400,
      );
    }
    await writeSettings(d.settings.stateDir, patch, revision, d.settings.seeds);
    d.log.info({ revision: revision + 1, patch }, "settings saved");
    return c.json(await settingsView());
  });

  // ---- rules ----

  const rulesView = async (): Promise<RulesView> => {
    const doc = await readRulesFile(d.rules.file);
    let inspection: Pick<RulesView, "defaults" | "rules" | "resolved">;
    try {
      inspection = inspectRules(doc.text, d.rules.pairs);
    } catch (err) {
      inspection = { defaults: null, rules: [], resolved: { ok: false, error: (err as Error).message } };
    }
    return {
      account: d.wallet,
      file: d.rules.file,
      etag: doc.etag,
      mtimeMs: doc.mtimeMs,
      raw: doc.text,
      ...inspection,
      pairs: d.rules.pairs.map((p) => ({ symbol: p.symbol, name: p.name, available: p.available !== false })),
    };
  };

  app.get("/api/rules", async (c) => c.json(await rulesView()));

  app.put("/api/rules", async (c) => {
    const edit = (await parseBody(c, RulesBody)) as unknown as RulesEdit;
    const current = await readRulesFile(d.rules.file);
    if (current.etag !== edit.etag) {
      throw new RulesError("the rules changed since they were loaded; reload and try again", 409, "etag_conflict");
    }
    const next = applyRulesEdit(current.text, edit);
    await saveRulesText(d.rules.file, next, edit.etag, d.rules.pairs);
    d.log.info({ rules: edit.rules.length }, "rules saved");
    return c.json(await rulesView());
  });

  app.put("/api/rules/raw", async (c) => {
    const { etag, raw } = await parseBody(c, RawRulesBody);
    await saveRulesText(d.rules.file, raw, etag, d.rules.pairs);
    d.log.info({ bytes: raw.length }, "rules saved (raw)");
    return c.json(await rulesView());
  });

  app.all("/api/*", (c) => c.json<ApiError>({ error: "Not found", code: "not_found" }, 404));

  app.onError((err, c) => {
    if (err instanceof ClaimError) {
      const body: ApiError = { error: err.message, code: err.code };
      if (err.claim) body.claim = err.claim;
      return c.json(body, err.status);
    }
    if (err instanceof SwapError) {
      const body: ApiError = { error: err.message, code: err.code };
      if (err.swap) body.swap = err.swap;
      return c.json(body, err.status);
    }
    if (err instanceof DeployError) {
      const body: ApiError = { error: err.message, code: err.code };
      if (err.deploy) body.deploy = err.deploy;
      return c.json(body, err.status);
    }
    if (err instanceof BotError) {
      const body: ApiError = { error: err.message, code: err.code };
      if (err.logTail) body.logTail = err.logTail;
      return c.json(body, err.status);
    }
    if (err instanceof PrivyAuthError || err instanceof LongApiError) {
      return c.json<ApiError>({ error: err.message, code: "upstream" }, 502);
    }
    if (err instanceof RulesError) return c.json<ApiError>({ error: err.message, code: err.code }, err.status);
    if (err instanceof ImageError) return c.json<ApiError>({ error: err.message, code: err.code }, err.status);
    if (err instanceof SettingsConflict)
      return c.json<ApiError>({ error: err.message, code: "revision_conflict" }, 409);
    if (err instanceof BodyError) return c.json<ApiError>({ error: err.message, code: err.code }, 400);
    d.log.error({ err: err.message, path: c.req.path }, "dashboard request failed");
    return c.json<ApiError>({ error: "Internal error", code: "internal" }, 500);
  });

  if (staticServed) {
    app.use("/*", serveStatic({ root: d.staticDir }));
    app.get("/*", serveStatic({ root: d.staticDir, path: "index.html" }));
  } else {
    app.get("/*", (c) =>
      c.text("Dashboard UI is not built yet. Run `npm run dashboard:build` (or `npm run dashboard`).", 404),
    );
  }

  return app;
}
