import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Address } from "viem";
import { DashboardStore } from "../src/dashboard/store.js";
import type { ClaimRecord } from "../src/dashboard/types.js";

const TOKEN = "0xd3913e4AcEd9a4f73cEdfB479Cefd3DB9af31E18" as Address;

function claim(id: string, status: ClaimRecord["status"] = "pending", token: Address = TOKEN): ClaimRecord {
  return {
    id,
    tokenAddress: token,
    txHash: "0xabc",
    status,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    expectedFees0: "1",
    expectedFees1: "2",
    currency0: TOKEN,
    currency1: TOKEN,
    gasWei: status === "confirmed" ? "100" : null,
    error: null,
  };
}

describe("DashboardStore", () => {
  let dir: string;
  const stores: DashboardStore[] = [];
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-dash-"));
  });
  afterEach(async () => {
    // Let queued atomic writes land before the directory goes away (Windows refuses to remove a busy dir).
    await Promise.all(stores.splice(0).map((s) => s.flush()));
    await rm(dir, { recursive: true, force: true });
  });
  const open = async (): Promise<DashboardStore> => {
    const store = new DashboardStore(dir);
    await store.load();
    stores.push(store);
    return store;
  };

  it("starts empty when the file is missing and round-trips through disk", async () => {
    const store = await open();
    expect(store.claims).toEqual([]);
    store.putReceipt("0xAB", {
      gasUsed: "1",
      effectiveGasPrice: "2",
      gasWei: "2",
      status: "success",
      blockNumber: "9",
    });
    store.upsertClaim(claim("a"));
    store.setEthUsd(2500);
    await store.flush();
    const raw = JSON.parse(await readFile(join(dir, "dashboard.json"), "utf8")) as { version: number };
    expect(raw.version).toBe(1);

    const again = await open();
    expect(again.getReceipt("0xab")?.gasWei).toBe("2");
    expect(again.findClaim("a")?.status).toBe("pending");
    expect(again.ethUsd?.price).toBe(2500);
  });

  it("carries fields it does not know through a write, so an older build cannot erase a newer one's data", async () => {
    await writeFile(
      join(dir, "dashboard.json"),
      JSON.stringify({ version: 1, receipts: {}, claims: [], futureThing: [{ keep: true }] }),
      "utf8",
    );
    const store = await open();
    store.setEthUsd(1);
    await store.flush();
    const raw = JSON.parse(await readFile(join(dir, "dashboard.json"), "utf8")) as { futureThing: unknown };
    expect(raw.futureThing).toEqual([{ keep: true }]);
  });

  it("reads a tweet record from before counts were kept, and stamps the current version on a write", async () => {
    await writeFile(
      join(dir, "dashboard.json"),
      JSON.stringify({
        version: 1,
        tweets: {
          "1": {
            id: "1",
            url: "https://x.com/a/status/1",
            text: "old",
            authorName: "A",
            authorHandle: "a",
            mediaUrls: [],
            fetchedAt: "2026-09-01T00:00:00.000Z",
          },
        },
      }),
      "utf8",
    );
    const store = await open();
    expect(store.getTweet("1")).toEqual({
      version: 1,
      id: "1",
      url: "https://x.com/a/status/1",
      text: "old",
      authorName: "A",
      authorHandle: "a",
      avatarUrl: null,
      verified: false,
      mediaUrls: [],
      kind: "original",
      createdAt: null,
      stats: null,
      replyTo: null,
      parent: null,
      fetchedAt: "2026-09-01T00:00:00.000Z",
    });
    const written = store.putTweet({
      id: "2",
      url: "https://x.com/a/status/2",
      text: "new",
      authorName: "A",
      authorHandle: "a",
      avatarUrl: null,
      verified: true,
      mediaUrls: [],
      kind: "quote",
      createdAt: null,
      stats: { likes: 1, replies: 0, retweets: null, views: null },
      replyTo: null,
      parent: {
        id: "0",
        url: "https://x.com/b/status/0",
        text: "quoted",
        authorName: "B",
        authorHandle: "b",
        avatarUrl: null,
        verified: false,
        mediaUrls: [],
        createdAt: null,
        stats: { likes: 5, replies: 2, retweets: 1, views: null },
      },
    });
    expect(written.version).toBe(2);
    await store.flush();
    const again = await open();
    expect(again.getTweet("2")).toEqual(written);
  });

  it("keeps author profiles by handle, the newest two thousand", async () => {
    const store = await open();
    const written = store.putProfile("toly", { followers: 12, joinedAt: null }, "2026-09-27T00:00:00.000Z");
    expect(written).toEqual({ followers: 12, joinedAt: null, fetchedAt: "2026-09-27T00:00:00.000Z" });
    await store.flush();
    expect((await open()).getProfile("toly")).toEqual(written);
    for (let i = 0; i < 2000; i++) {
      store.putProfile(`h${i}`, { followers: i, joinedAt: null }, new Date(1_700_000_000_000 + i * 1000).toISOString());
    }
    // toly's lookup is the newest of all, so the oldest of the batch made room for it.
    expect(store.getProfile("toly")).toEqual(written);
    expect(store.getProfile("h0")).toBeUndefined();
    expect(store.getProfile("h1")).toBeDefined();
  });

  it("tracks the latest and pending claim per token, newest first", async () => {
    const store = await open();
    store.upsertClaim(claim("a", "confirmed"));
    store.upsertClaim(claim("b", "pending"));
    store.upsertClaim(claim("c", "failed", "0x0000000000000000000000000000000000000001"));
    expect(store.claims.map((c) => c.id)).toEqual(["c", "b", "a"]);
    expect(store.latestClaimFor(TOKEN)?.id).toBe("b");
    expect(store.pendingClaimFor(TOKEN)?.id).toBe("b");
    store.upsertClaim({ ...claim("b", "confirmed"), gasWei: "50" });
    expect(store.pendingClaimFor(TOKEN)).toBeUndefined();
    expect(store.claimGasWei).toBe(150n);
  });

  it("keeps the claim history bounded", async () => {
    const store = await open();
    for (let i = 0; i < 505; i++) store.upsertClaim(claim(`c${i}`, "confirmed"));
    expect(store.claims).toHaveLength(500);
    expect(store.findClaim("c0")).toBeUndefined();
    expect(store.findClaim("c504")).toBeDefined();
  });
});
