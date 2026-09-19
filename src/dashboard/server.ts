import { existsSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Address } from "viem";
import type { Logger } from "../logger.js";
import { ROBINHOOD_CHAIN_ID } from "../long/constants.js";
import { ClaimError, type ClaimService } from "./claims.js";
import type { PortfolioService } from "./service.js";
import { SwapError, type SwapService } from "./swaps.js";
import type { ApiError, HealthView, SwapRequest } from "./types.js";

/** Browsers cannot add this header from a plain form or cross-site request, which is what keeps claims local. */
export const REQUEST_HEADER = "x-requested-with";
export const REQUEST_HEADER_VALUE = "elimeme-dashboard";

export interface ServerDeps {
  portfolio: PortfolioService;
  claims: ClaimService;
  swaps: SwapService;
  /** Also accepts a refresh of the long.xyz fee index; used by the Claim flow's manual refresh. */
  refreshFees: (token: Address) => Promise<unknown>;
  wallet: Address;
  staticDir: string;
  allowedOrigins: string[];
  log: Logger;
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
