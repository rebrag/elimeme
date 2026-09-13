import { existsSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Address } from "viem";
import type { Logger } from "../logger.js";
import { ROBINHOOD_CHAIN_ID } from "../long/constants.js";
import { ClaimError, type ClaimService } from "./claims.js";
import type { PortfolioService } from "./service.js";
import type { ApiError, HealthView } from "./types.js";

/** Browsers cannot add this header from a plain form or cross-site request, which is what keeps claims local. */
export const REQUEST_HEADER = "x-requested-with";
export const REQUEST_HEADER_VALUE = "elimeme-dashboard";

export interface ServerDeps {
  portfolio: PortfolioService;
  claims: ClaimService;
  /** Also accepts a refresh of the long.xyz fee index; used by the Claim flow's manual refresh. */
  refreshFees: (token: Address) => Promise<unknown>;
  wallet: Address;
  staticDir: string;
  allowedOrigins: string[];
  log: Logger;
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

  app.all("/api/*", (c) => c.json<ApiError>({ error: "Not found", code: "not_found" }, 404));

  app.onError((err, c) => {
    if (err instanceof ClaimError) {
      const body: ApiError = { error: err.message, code: err.code };
      if (err.claim) body.claim = err.claim;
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
