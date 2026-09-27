import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROFILE_RETRY_MS, PROFILE_TTL_MS, ProfileService } from "../src/dashboard/profiles.js";
import { DashboardStore } from "../src/dashboard/store.js";
import { FX_PROFILE_URL, FxProfileFetcher, parseFxProfile } from "../src/feed/profile.js";

const fxAnswer = {
  code: 200,
  message: "OK",
  user: {
    screen_name: "Zhencantdev",
    followers: 926,
    following: 661,
    name: "Zhen",
    joined: "Fri Nov 03 15:05:06 +0000 2017",
    verification: { verified: true, type: "individual" },
  },
};

describe("FxProfileFetcher", () => {
  const log = { info: vi.fn(), warn: vi.fn() } as never;

  it("parses the followers and the join date, and nothing from an answer without a user", () => {
    expect(parseFxProfile(fxAnswer)).toEqual({ followers: 926, joinedAt: "2017-11-03T15:05:06.000Z" });
    expect(parseFxProfile({ code: 404, message: "NOT_FOUND" })).toBeUndefined();
    expect(parseFxProfile({ user: { followers: "many" } })).toBeUndefined();
    expect(parseFxProfile({ user: { followers: 12 } })).toEqual({ followers: 12, joinedAt: null });
  });

  it("asks FixTweet for the handle, tries a 404 once more, and gives up quietly on anything else", async () => {
    const urlOf = (input: string | URL | Request): string => (input instanceof Request ? input.url : String(input));
    let flaky = 1;
    const calls = vi.fn((input: string | URL | Request) => {
      const url = urlOf(input);
      if (url === `${FX_PROFILE_URL}/Zhencantdev`) return new Response(JSON.stringify(fxAnswer), { status: 200 });
      // FixTweet answers 404 for a real account now and then; the next try gets it.
      if (url === `${FX_PROFILE_URL}/flaky` && flaky-- <= 0) return new Response(JSON.stringify(fxAnswer));
      return new Response("{}", { status: 404 });
    });
    const fetchImpl = ((input: string | URL | Request) => Promise.resolve(calls(input))) as typeof fetch;
    const fetcher = new FxProfileFetcher(log, fetchImpl, 5000, FX_PROFILE_URL, 0);
    expect(await fetcher.fetch("Zhencantdev")).toEqual({ followers: 926, joinedAt: "2017-11-03T15:05:06.000Z" });
    expect(calls).toHaveBeenCalledTimes(1);
    expect(await fetcher.fetch("flaky")).toEqual({ followers: 926, joinedAt: "2017-11-03T15:05:06.000Z" });
    expect(calls).toHaveBeenCalledTimes(3);
    expect(await fetcher.fetch("nobody")).toBeUndefined();
    expect(calls).toHaveBeenCalledTimes(5);
    const broken = new FxProfileFetcher(log, () => Promise.reject(new Error("offline")));
    expect(await broken.fetch("Zhencantdev")).toBeUndefined();
  });
});

describe("ProfileService", () => {
  let dir: string;
  let store: DashboardStore;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "elimeme-profiles-"));
    store = new DashboardStore(dir);
    await store.load();
  });
  afterEach(async () => {
    await store.flush();
    await rm(dir, { recursive: true, force: true });
  });

  const service = (
    answer: () => { followers: number | null; joinedAt: string | null } | undefined,
    clock: { t: number },
  ) => {
    const fetcher = { fetch: vi.fn(() => Promise.resolve(answer())) };
    const log = { info: vi.fn(), warn: vi.fn() } as never;
    return { service: new ProfileService({ store, fetcher, log, now: () => clock.t }), fetcher };
  };

  it("looks a handle up once a day and serves the stored numbers in between, case aside", async () => {
    const clock = { t: Date.parse("2026-09-27T00:00:00Z") };
    const { service: s, fetcher } = service(() => ({ followers: 926, joinedAt: "2017-11-03T15:05:06.000Z" }), clock);
    expect(await s.get("Zhencantdev")).toEqual({ followers: 926, joinedAt: "2017-11-03T15:05:06.000Z" });
    expect(await s.get("zhencantdev")).toEqual({ followers: 926, joinedAt: "2017-11-03T15:05:06.000Z" });
    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
    expect(fetcher.fetch).toHaveBeenCalledWith("zhencantdev");
    expect(store.getProfile("zhencantdev")).toEqual({
      followers: 926,
      joinedAt: "2017-11-03T15:05:06.000Z",
      fetchedAt: "2026-09-27T00:00:00.000Z",
    });
    clock.t += PROFILE_TTL_MS + 1;
    await s.get("zhencantdev");
    expect(fetcher.fetch).toHaveBeenCalledTimes(2);
  });

  it("makes one lookup for a handle asked about many times at once", async () => {
    const clock = { t: Date.parse("2026-09-27T00:00:00Z") };
    const { service: s, fetcher } = service(() => ({ followers: 7, joinedAt: null }), clock);
    const answers = await Promise.all(["Toly", "toly", "TOLY", "toly"].map((h) => s.get(h)));
    expect(answers).toEqual(Array<unknown>(4).fill({ followers: 7, joinedAt: null }));
    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
    await s.get("toly");
    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps the older numbers when a lookup fails, and holds a miss for an hour", async () => {
    const clock = { t: Date.parse("2026-09-27T00:00:00Z") };
    let up = true;
    const { service: s, fetcher } = service(() => (up ? { followers: 5, joinedAt: null } : undefined), clock);
    expect(await s.get("a")).toEqual({ followers: 5, joinedAt: null });
    up = false;
    clock.t += PROFILE_TTL_MS + 1;
    expect(await s.get("a")).toEqual({ followers: 5, joinedAt: null });
    expect(await s.get("b")).toBeNull();
    expect(await s.get("b")).toBeNull();
    expect(fetcher.fetch).toHaveBeenCalledTimes(3);
    clock.t += PROFILE_RETRY_MS + 1;
    expect(await s.get("b")).toBeNull();
    expect(fetcher.fetch).toHaveBeenCalledTimes(4);
  });
});
