import { describe, expect, it, vi } from "vitest";
import {
  ensureTracked,
  isTracked,
  J7Accounts,
  J7ApiError,
  normalizeHandle,
  type J7Watched,
} from "../src/feed/j7accounts.js";

/** A j7tracker account server in memory: a main feed, a pool, and a slot count that refuses private adds at zero. */
function fakeServer(init: { main?: string[]; pool?: string[]; slots?: number } = {}) {
  const state = {
    main: new Set(init.main ?? []),
    pool: new Set(init.pool ?? []),
    custom: new Set<string>(),
    added: new Set<string>(),
    slots: init.slots ?? 0,
  };
  const calls: { method: string; path: string; body: unknown }[] = [];
  const reply = (status: number, body: unknown) =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  const fetchImpl: typeof fetch = (input, reqInit) => {
    const url = new URL(input as string);
    const method = reqInit?.method ?? "GET";
    const body = reqInit?.body ? (JSON.parse(reqInit.body as string) as Record<string, unknown>) : null;
    calls.push({ method, path: url.pathname, body });
    if (new Headers(reqInit?.headers).get("x-session-id") !== "token") return reply(401, { ok: false, error: "nope" });
    if (url.pathname === "/api/watched-accounts") {
      return reply(200, {
        success: true,
        x: { accounts: [...state.main].map((h) => ({ handle: h.toUpperCase(), name: h })) },
        custom: {
          accounts: [...state.custom],
          availableAccounts: [...state.added],
          maxAccounts: state.slots,
          deployCount: 3,
        },
        available: { accounts: [...state.pool], total: state.pool.size },
      });
    }
    if (url.pathname === "/api/accounts/available" && method === "POST") {
      for (const h of (body as { handles: string[] }).handles) if (state.pool.has(h)) state.added.add(h);
      return reply(200, { ok: true });
    }
    if (url.pathname === "/api/accounts" && method === "POST") {
      if (state.custom.size >= state.slots) {
        return reply(403, { ok: false, code: "no_deploys", error: "You need at least 15 deploys. You have 3." });
      }
      state.custom.add((body as { handle: string }).handle);
      return reply(200, { ok: true });
    }
    return reply(404, { ok: false, error: "not found" });
  };
  const api = new J7Accounts({ jwt: "token", baseUrl: "https://core.test/", fetch: fetchImpl });
  return { state, calls, api, fetchImpl };
}

describe("j7tracker accounts", () => {
  it("keys handles the way j7tracker does", () => {
    expect(normalizeHandle(" @Elon Musk ")).toBe("elonmusk");
    const watched: J7Watched = {
      main: new Set(["tesla"]),
      custom: new Set(["me"]),
      added: new Set(["them"]),
      pool: new Set(["them", "other"]),
      slots: { max: 1, used: 1, deployCount: 0 },
    };
    expect(isTracked(watched, "@Tesla")).toBe(true);
    expect(isTracked(watched, "me")).toBe(true);
    expect(isTracked(watched, "them")).toBe(true);
    // In the pool is not on the feed until it is added.
    expect(isTracked(watched, "other")).toBe(false);
  });

  it("reads the watched list into lower-cased sets", async () => {
    const { api } = fakeServer({ main: ["tesla"], pool: ["amd"], slots: 2 });
    const watched = await api.watched();
    expect([...watched.main]).toEqual(["tesla"]);
    expect([...watched.pool]).toEqual(["amd"]);
    expect(watched.slots).toEqual({ max: 2, used: 0, deployCount: 3 });
  });

  it("turns a refusal into an error carrying the server's message and code", async () => {
    const { api } = fakeServer({ slots: 0 });
    const err = await api.addCustom("newbie").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(J7ApiError);
    expect((err as J7ApiError).code).toBe("no_deploys");
    expect((err as J7ApiError).message).toContain("15 deploys");
    const bad = new J7Accounts({ jwt: "wrong", baseUrl: "https://core.test", fetch: fakeServer().fetchImpl });
    await expect(bad.watched()).rejects.toMatchObject({ code: "unauthorized" });
  });

  it("adds what the pool offers, takes a slot when there is one, and reports the rest with the reason", async () => {
    const { api, state, calls } = fakeServer({ main: ["tesla"], pool: ["amd", "intel"], slots: 1 });
    const now = () => new Date("2026-09-19T12:00:00Z");
    const result = await ensureTracked(api, ["@Tesla", "amd", "newbie", "another", "amd", ""], now);
    expect(result.checkedAt).toBe("2026-09-19T12:00:00.000Z");
    // Private adds go in handle order, so "another" gets the one slot and "newbie" is refused.
    expect(result.tracked).toEqual(["amd", "another", "tesla"]);
    expect(result.added).toEqual(["amd", "another"]);
    expect(result.untracked).toEqual([{ handle: "newbie", reason: "You need at least 15 deploys. You have 3." }]);
    expect(result.slots).toEqual({ max: 1, used: 1, deployCount: 3 });
    expect([...state.added]).toEqual(["amd"]);
    expect([...state.custom]).toEqual(["another"]);
    // One batch for the pool, one call per private add, and the list read again afterwards.
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /api/watched-accounts",
      "POST /api/accounts/available",
      "POST /api/accounts",
      "POST /api/accounts",
      "GET /api/watched-accounts",
    ]);
    expect(calls[1]?.body).toEqual({ handles: ["amd"] });
  });

  it("makes no change when every handle is already on the feed", async () => {
    const { api, calls } = fakeServer({ main: ["tesla", "nvidia"] });
    const result = await ensureTracked(api, ["tesla", "NVIDIA"]);
    expect(result.tracked).toEqual(["nvidia", "tesla"]);
    expect(result.added).toEqual([]);
    expect(result.untracked).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("blames a failed pool add on each handle in the batch and carries on with the private adds", async () => {
    const { api, state } = fakeServer({ pool: ["amd"], slots: 1 });
    const failing = {
      watched: () => api.watched(),
      addAvailable: vi.fn(() => Promise.reject(new J7ApiError("request timed out", null, "timeout"))),
      addCustom: (h: string) => api.addCustom(h),
    };
    const result = await ensureTracked(failing, ["amd", "newbie"]);
    expect(result.untracked).toEqual([{ handle: "amd", reason: "request timed out" }]);
    expect(result.added).toEqual(["newbie"]);
    expect([...state.custom]).toEqual(["newbie"]);
  });
});
