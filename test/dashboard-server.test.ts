import { describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import { ClaimError, type ClaimService } from "../src/dashboard/claims.js";
import { createDashboardApp, REQUEST_HEADER_VALUE } from "../src/dashboard/server.js";
import type { PortfolioService } from "../src/dashboard/service.js";
import { SwapError, type SwapService } from "../src/dashboard/swaps.js";
import type { ClaimRecord, Portfolio, SwapQuoteView, SwapRecord } from "../src/dashboard/types.js";

const WALLET = "0xD4A2F1679EAC382f13068d2e0b47D37FFc94B13F" as Address;
const TOKEN = "0xd3913e4AcEd9a4f73cEdfB479Cefd3DB9af31E18" as Address;

const pending: ClaimRecord = {
  id: "c1",
  tokenAddress: TOKEN,
  txHash: "0xabc",
  status: "pending",
  startedAt: new Date().toISOString(),
  finishedAt: null,
  expectedFees0: "1",
  expectedFees1: "2",
  currency0: TOKEN,
  currency1: TOKEN,
  gasWei: null,
  error: null,
};

const pendingSwap: SwapRecord = {
  id: "s1",
  tokenAddress: TOKEN,
  symbol: "RIA",
  decimals: 18,
  kind: "token",
  status: "pending",
  step: "swapping",
  provider: "rialto",
  slippageBps: 100,
  startedAt: new Date().toISOString(),
  finishedAt: null,
  amountIn: "5",
  expectedOutWei: "3",
  minOutWei: "2",
  receivedWei: null,
  approveTxHash: null,
  txHash: "0xdef",
  gasWei: null,
  error: null,
};

const quote: SwapQuoteView = {
  tokenAddress: TOKEN,
  symbol: "RIA",
  decimals: 18,
  kind: "token",
  amountIn: "5",
  amountOutWei: "3",
  minOutWei: "2",
  provider: "rialto",
  slippageBps: 100,
  priceImpactPct: null,
  needsApproval: true,
  quotedAt: new Date().toISOString(),
};

const portfolio: Portfolio = {
  summary: {
    wallet: WALLET,
    ethBalanceWei: "1",
    ethUsd: null,
    ethBalanceUsd: null,
    claimedUsd: 0,
    unclaimedUsd: 0,
    holdingsUsd: 0,
    numeraires: [],
    gasWeiLaunches: "0",
    gasWeiClaims: "0",
    gasWeiSwaps: "0",
    gasUsd: null,
    soldWei: "0",
    soldUsd: null,
    netUsd: null,
    tokenCount: 0,
    failedLaunches: 0,
    generatedAt: new Date().toISOString(),
  },
  tokens: [],
};

function build() {
  const portfolioService = {
    getPortfolio: vi.fn(() => Promise.resolve(portfolio)),
    getToken: vi.fn((address: string) =>
      Promise.resolve(address.toLowerCase() === TOKEN.toLowerCase() ? { address: TOKEN } : undefined),
    ),
    findLaunch: vi.fn((address: string) =>
      Promise.resolve(address.toLowerCase() === TOKEN.toLowerCase() ? { tokenAddress: TOKEN } : undefined),
    ),
    invalidate: vi.fn(),
  };
  const claims = {
    start: vi.fn((address: string) => {
      if (address.toLowerCase() !== TOKEN.toLowerCase()) throw new ClaimError("unknown", 404, "unknown_token");
      throw new ClaimError("already pending", 409, "claim_pending", pending);
    }),
    get: vi.fn((id: string) => Promise.resolve(id === "c1" ? pending : undefined)),
    list: vi.fn(() => [pending]),
  };
  const swaps = {
    quote: vi.fn((req: { token: string }) => {
      if (req.token.toLowerCase() !== TOKEN.toLowerCase()) throw new SwapError("unknown", 404, "unknown_asset");
      return Promise.resolve(quote);
    }),
    start: vi.fn((req: { token: string }) => {
      if (req.token.toLowerCase() !== TOKEN.toLowerCase()) throw new SwapError("unknown", 404, "unknown_asset");
      throw new SwapError("already selling", 409, "swap_pending", pendingSwap);
    }),
    get: vi.fn((id: string) => Promise.resolve(id === "s1" ? pendingSwap : undefined)),
    list: vi.fn(() => Promise.resolve([pendingSwap])),
  };
  const refreshFees = vi.fn(() => Promise.resolve({}));
  const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
  const app = createDashboardApp({
    portfolio: portfolioService as unknown as PortfolioService,
    claims: claims as unknown as ClaimService,
    swaps: swaps as unknown as SwapService,
    refreshFees,
    wallet: WALLET,
    staticDir: "does-not-exist",
    allowedOrigins: ["http://127.0.0.1:4780"],
    log: log as never,
  });
  return { app, claims, swaps, refreshFees, portfolioService };
}

const guarded = { "X-Requested-With": REQUEST_HEADER_VALUE };

describe("dashboard API", () => {
  it("reports health and serves the portfolio", async () => {
    const { app } = build();
    const health = (await (await app.request("/api/health")).json()) as {
      ok: boolean;
      wallet: string;
      staticServed: boolean;
    };
    expect(health).toMatchObject({ ok: true, wallet: WALLET, staticServed: false });
    const res = await app.request("/api/portfolio?fresh=1");
    expect(res.status).toBe(200);
    expect(((await res.json()) as Portfolio).summary.wallet).toBe(WALLET);
  });

  it("refuses mutations that do not come from the dashboard page", async () => {
    const { app, claims } = build();
    const noHeader = await app.request(`/api/tokens/${TOKEN}/claim`, { method: "POST" });
    expect(noHeader.status).toBe(403);
    const badOrigin = await app.request(`/api/tokens/${TOKEN}/claim`, {
      method: "POST",
      headers: { ...guarded, Origin: "https://evil.example" },
    });
    expect(badOrigin.status).toBe(403);
    expect(claims.start).not.toHaveBeenCalled();
    const good = await app.request(`/api/tokens/${TOKEN}/claim`, {
      method: "POST",
      headers: { ...guarded, Origin: "http://127.0.0.1:4780" },
    });
    expect(good.status).toBe(409);
    expect(claims.start).toHaveBeenCalledTimes(1);
  });

  it("maps claim errors to their status and returns the pending record on 409", async () => {
    const { app } = build();
    const res = await app.request(`/api/tokens/${TOKEN}/claim`, { method: "POST", headers: guarded });
    expect(res.status).toBe(409);
    expect((await res.json()) as unknown).toMatchObject({ code: "claim_pending", claim: { id: "c1" } });
    const unknown = await app.request("/api/tokens/0x0000000000000000000000000000000000000001/claim", {
      method: "POST",
      headers: guarded,
    });
    expect(unknown.status).toBe(404);
  });

  it("serves tokens and claims, and 404s what it does not know", async () => {
    const { app } = build();
    expect((await app.request(`/api/tokens/${TOKEN}`)).status).toBe(200);
    expect((await app.request("/api/tokens/0x0000000000000000000000000000000000000001")).status).toBe(404);
    expect((await app.request("/api/claims/c1")).status).toBe(200);
    expect((await app.request("/api/claims/zzz")).status).toBe(404);
    expect(((await (await app.request("/api/claims")).json()) as ClaimRecord[]).map((c) => c.id)).toEqual(["c1"]);
    expect((await app.request("/api/nope")).status).toBe(404);
  });

  it("proxies the long.xyz fee refresh and invalidates the token", async () => {
    const { app, refreshFees, portfolioService } = build();
    const res = await app.request(`/api/tokens/${TOKEN}/fees/refresh`, { method: "POST", headers: guarded });
    expect(res.status).toBe(200);
    expect(refreshFees).toHaveBeenCalledWith(TOKEN);
    expect(portfolioService.invalidate).toHaveBeenCalledWith(TOKEN);
  });

  it("quotes and starts swaps from a JSON body, passing amount and slippage through", async () => {
    const { app, swaps } = build();
    const json = { ...guarded, "Content-Type": "application/json" };
    const quoted = await app.request("/api/swaps/quote", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ token: TOKEN, amount: "5", slippageBps: 50 }),
    });
    expect(quoted.status).toBe(200);
    expect(((await quoted.json()) as SwapQuoteView).amountOutWei).toBe("3");
    expect(swaps.quote).toHaveBeenCalledWith({ token: TOKEN, amount: "5", slippageBps: 50 });

    const started = await app.request("/api/swaps", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ token: TOKEN }),
    });
    expect(started.status).toBe(409);
    expect((await started.json()) as unknown).toMatchObject({ code: "swap_pending", swap: { id: "s1" } });
    expect(swaps.start).toHaveBeenCalledWith({ token: TOKEN });

    const noBody = await app.request("/api/swaps/quote", { method: "POST", headers: guarded, body: "not json" });
    expect(noBody.status).toBe(400);
    expect(swaps.quote).toHaveBeenCalledTimes(1);
    const noHeader = await app.request("/api/swaps", { method: "POST", body: JSON.stringify({ token: TOKEN }) });
    expect(noHeader.status).toBe(403);
  });

  it("serves swaps and 404s unknown ones", async () => {
    const { app } = build();
    expect(((await (await app.request("/api/swaps")).json()) as SwapRecord[]).map((s) => s.id)).toEqual(["s1"]);
    expect((await app.request("/api/swaps/s1")).status).toBe(200);
    expect((await app.request("/api/swaps/zzz")).status).toBe(404);
  });

  it("explains that the UI is not built instead of a blank 404", async () => {
    const { app } = build();
    const res = await app.request("/");
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("dashboard:build");
  });
});
