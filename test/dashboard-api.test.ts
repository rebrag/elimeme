import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LongApi } from "../src/long/api.js";
import { activePool } from "../src/long/assets.js";

const assetFixture = readFileSync(new URL("./fixtures/long-asset.json", import.meta.url), "utf8");
const feesFixture = readFileSync(new URL("./fixtures/long-builder-fees.json", import.meta.url), "utf8");
const TOKEN = "0xd3913e4AcEd9a4f73cEdfB479Cefd3DB9af31E18";
const WALLET = "0xD4A2F1679EAC382f13068d2e0b47D37FFc94B13F";

interface Captured {
  url: string;
  init: RequestInit;
}

function fakeFetch(respond: (url: string) => Response, captured: Captured[] = []): typeof fetch {
  return (url, init) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    captured.push({ url: href, init: init ?? {} });
    return Promise.resolve(respond(href));
  };
}

describe("LongApi read endpoints", () => {
  it("fetches and parses an asset record", async () => {
    const captured: Captured[] = [];
    const api = new LongApi(fakeFetch(() => new Response(assetFixture, { status: 200 }), captured));
    const asset = await api.getAssetDetails(TOKEN);
    expect(captured[0]?.url).toBe(`https://api.long.xyz/v1/assets/${TOKEN}?chainId=4663`);
    expect((captured[0]?.init.headers as Record<string, string>)["x-api-key"]).toMatch(/^lxyz_/);
    expect(asset?.asset_address.toLowerCase()).toBe(TOKEN.toLowerCase());
    const pool = asset ? activePool(asset) : null;
    expect(pool?.base_token?.token_symbol).toBe("RIA");
    expect(pool?.base_token?.token_image_public_url).toContain("storage.long.xyz/tokens/");
    expect(pool?.pool_market_data?.pool_market_cap).toBeCloseTo(20043.8, 0);
    expect(pool?.pool_market_data?.pool_price).toBeCloseTo(2.0044e-5, 8);
    expect(pool?.pool_current_fdv_usd).toBeGreaterThan(1e21);
    expect(pool?.pool_id).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("returns null for an asset long.xyz has not indexed", async () => {
    const api = new LongApi(
      fakeFetch(() => new Response(JSON.stringify({ code: "ASSET_NOT_FOUND" }), { status: 404 })),
    );
    expect(await api.getAssetDetails(TOKEN)).toBeNull();
  });

  it("asks for builder fees with the beneficiary and parses the balances", async () => {
    const captured: Captured[] = [];
    const api = new LongApi(fakeFetch(() => new Response(feesFixture, { status: 200 }), captured));
    const fees = await api.getBuilderFees(TOKEN, WALLET);
    const url = new URL(captured[0]?.url ?? "");
    expect(url.pathname).toBe("/v1/assets/builder-fees");
    expect(url.searchParams.get("chainId")).toBe("4663");
    expect(url.searchParams.get("assetAddress")).toBe(TOKEN);
    expect(url.searchParams.get("beneficiary")).toBe(WALLET);
    expect(fees.available).toBe(true);
    expect(fees.unclaimed_fees0).toMatch(/^\d+$/);
    expect(fees.unclaimed_usd_scaled === null || /^\d+$/.test(fees.unclaimed_usd_scaled)).toBe(true);
  });

  it("posts the refresh request the way the app does", async () => {
    const captured: Captured[] = [];
    const body = {
      result: {
        available: true,
        claimed_fees0: "1",
        claimed_fees1: "2",
        unclaimed_fees0: "0",
        unclaimed_fees1: "0",
        claimed_usd_scaled: "3000000000000000000",
        unclaimed_usd_scaled: null,
      },
    };
    const api = new LongApi(fakeFetch(() => new Response(JSON.stringify(body), { status: 200 }), captured));
    const fees = await api.refreshBuilderFees(TOKEN, WALLET);
    expect(captured[0]?.url).toBe("https://api.long.xyz/v1/assets/builder-fees/refresh");
    expect(captured[0]?.init.method).toBe("POST");
    expect(JSON.parse(captured[0]?.init.body as string)).toEqual({
      chainId: 4663,
      assetAddress: TOKEN,
      beneficiary: WALLET,
    });
    expect(fees.claimed_usd_scaled).toBe("3000000000000000000");
    expect(fees.unclaimed_usd_scaled).toBeNull();
  });

  it("surfaces backend errors", async () => {
    const api = new LongApi(
      fakeFetch(() => new Response(JSON.stringify({ message: "rate limited" }), { status: 429 })),
    );
    await expect(api.getBuilderFees(TOKEN, WALLET)).rejects.toThrow(/rate limited/);
  });
});
