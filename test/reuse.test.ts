import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CoinIdea } from "../src/brain/claude.js";
import {
  GMGN_SEARCH_URL,
  GmgnLogoFinder,
  compact,
  matchTier,
  normalizeName,
  parseSearch,
  rankCandidates,
  rejectReason,
  searchQueries,
  searchWord,
  tokens,
  type GmgnCoin,
} from "../src/brain/reuse.js";
import { keepsWholeTicker } from "../src/config/ticker-suffixes.js";
import { BROWSER_USER_AGENT } from "../src/long/constants.js";

function coin(over: Partial<GmgnCoin> & { name: string }): GmgnCoin {
  return {
    chain: "sol",
    address: `addr-${over.name}`,
    symbol: over.name.toUpperCase().replace(/[^A-Z]/g, ""),
    logo: `https://gmgn.ai/external-res/${over.name.replace(/\W/g, "")}_v2.webp`,
    ath_market_cap: 100_000,
    mcp: 1000,
    holder_count: 10,
    is_honeypot: false,
    launchpad: "pump",
    ...over,
  };
}

const idea: CoinIdea = {
  hook: "the jacket",
  launch: true,
  score: 8,
  name: "Jensen Huang",
  ticker: "JENSEN",
  alternates: ["HUANG", "JHH", "LEATHER"],
  joke: "The leather jacket is the real CEO",
  keyword: "leather jacket",
  imagePrompt: "A cartoon in a leather jacket",
};

describe("name normalisation", () => {
  it("lowercases, strips diacritics, a leading $ and punctuation", () => {
    expect(normalizeName("$Jensen  Huáng!")).toBe("jensen huang");
    expect(compact("Jensen-Huang")).toBe("jensenhuang");
  });
  it("drops stopwords from token sets", () => {
    expect(tokens("The Jensen Huang Coin")).toEqual(["jensen", "huang"]);
  });
});

describe("matchTier", () => {
  it("matches the exact name or a symbol equal to the compacted name", () => {
    expect(matchTier(idea, coin({ name: "jensen huang" }))).toBe("name");
    expect(matchTier(idea, coin({ name: "Something", symbol: "JensenHuang" }))).toBe("name");
  });
  it("accepts a name that nests the idea's words when they cover more than half", () => {
    expect(matchTier(idea, coin({ name: "Jensen Huang Coin" }))).toBe("name");
    expect(matchTier(idea, coin({ name: "Jensen Huang Leather Jacket Club" }))).toBeUndefined();
  });
  it("rejects a partial overlap and a one-word idea that is only contained", () => {
    expect(matchTier(idea, coin({ name: "Huang Dynasty", symbol: "HD" }))).toBeUndefined();
    expect(matchTier({ name: "Cybertruck", ticker: "TRUCK" }, coin({ name: "Pink Cybertruck" }))).toBeUndefined();
  });
  it("falls back to the ticker or an alternate only when it is at least three letters", () => {
    expect(matchTier(idea, coin({ name: "Leather Man", symbol: "JENSEN" }))).toBe("ticker");
    expect(matchTier(idea, coin({ name: "Leather Man", symbol: "JHH" }))).toBe("ticker");
    expect(matchTier({ name: "Cybertruck", ticker: "CT" }, coin({ name: "Cat", symbol: "CT" }))).toBeUndefined();
  });
  it("searches the ticker's word, the name run together, then the alternates, once each", () => {
    expect(searchQueries(idea)).toEqual(["jensen", "jensenhuang", "huang", "jhh", "leather"]);
    expect(searchQueries({ name: "Jensen", ticker: "JENSEN", alternates: ["JJ", "jensen"] })).toEqual(["jensen"]);
    expect(searchQueries({ name: "Did It Again", ticker: "DIDITAGAIN", alternates: ["AGAIN"] })).toEqual([
      "again",
      "diditagain",
    ]);
  });
});

describe("searchWord", () => {
  it("reduces a ticker made of the name's words to its longest word", () => {
    expect(searchWord("DIDITAGAIN", "Did It Again")).toBe("again");
    expect(searchWord("DIDIT", "Did It Again")).toBe("did");
    expect(searchWord("JENSENHUANG", "Jensen Huang")).toBe("jensen");
  });
  it("keeps a one-word ticker, an acronym, and anything not built from the name", () => {
    expect(searchWord("AGAIN", "Did It Again")).toBe("again");
    expect(searchWord("OOTW", "Out Of This World")).toBe("ootw");
    expect(searchWord("PINK", "Pink Cybertruck Era")).toBe("pink");
  });
  it("keeps a compound ticker whole when it ends in a listed exception", () => {
    expect(searchWord("GPUMAXXING", "GPU Maxxing")).toBe("gpumaxxing");
    expect(searchWord("GPT6", "GPT 6")).toBe("gpt6");
    expect(searchWord("ELONDOG", "Elon Dog")).toBe("elondog");
    expect(keepsWholeTicker("WEB3")).toBe(true);
    expect(keepsWholeTicker("DOG")).toBe(false);
    expect(searchWord("GPUMAXXING", "GPU Maxxing", () => false)).toBe("maxxing");
  });
});

describe("rankCandidates", () => {
  const coins: GmgnCoin[] = [
    coin({ name: "Jensen Huang", ath_market_cap: 30_000, holder_count: 500 }),
    coin({ name: "Jensen Huang Coin", ath_market_cap: 900_000, chain: "robinhood" }),
    coin({ name: "Leather Jacket", symbol: "JENSEN", ath_market_cap: 5_000_000 }),
    coin({ name: "Jensen Huang", logo: "", ath_market_cap: 8_000_000 }),
    coin({ name: "Jensen Huang", is_honeypot: true, ath_market_cap: 7_000_000 }),
    coin({ name: "Jensen Huang", ath_market_cap: 24_999, address: "low" }),
    coin({ name: "Jensen Huang", ath_market_cap: 200_000, logo: "https://gmgn.ai/external-res/dup_v2.webp" }),
    coin({ name: "JENSEN HUANG", ath_market_cap: 400_000, logo: "https://gmgn.ai/external-res/dup_v2.webp" }),
    coin({ name: "Nvidia", ath_market_cap: 9_000_000 }),
  ];
  it("prefers name matches by all-time-high, then ticker matches, and drops the rest", () => {
    const ranked = rankCandidates(idea, coins, 25_000);
    expect(ranked.map((r) => [r.coin.name, r.tier, r.ath])).toEqual([
      ["Jensen Huang Coin", "name", 900_000],
      ["JENSEN HUANG", "name", 400_000],
      ["Jensen Huang", "name", 30_000],
      ["Leather Jacket", "ticker", 5_000_000],
    ]);
  });
  it("explains each rejection", () => {
    expect(rejectReason(idea, coins[3]!, 25_000)).toBe("no-logo");
    expect(rejectReason(idea, coins[4]!, 25_000)).toBe("honeypot");
    expect(rejectReason(idea, coins[5]!, 25_000)).toBe("below-ath");
    expect(rejectReason(idea, coins[8]!, 25_000)).toBe("no-match");
    expect(rejectReason(idea, coins[0]!, 25_000)).toBeUndefined();
  });
});

describe("parseSearch", () => {
  it("drops malformed rows and rejects a non-success envelope", () => {
    const raw = { ...coin({ name: "A" }), ath_market_cap: "175176.5", mcp: "5878.1", holder_count: 546 };
    const ok = parseSearch({ code: 0, data: { coins: [raw, { name: 5 }], wallets: [] } });
    expect(ok.map((c) => [c.name, c.ath_market_cap, c.mcp, c.holder_count])).toEqual([["A", 175176.5, 5878.1, 546]]);
    expect(() => parseSearch({ code: 40000400, msg: "network not supported", data: {} })).toThrow(/40000400/);
  });
});

describe("GmgnLogoFinder", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "reuse-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
  const log = pino({ level: "silent" });

  function fakeFetch(opts: {
    /** Coins returned for every query, or per query keyed by the raw `q` value. */
    coins?: GmgnCoin[] | Record<string, GmgnCoin[]>;
    searchStatus?: number;
    logoStatus?: number;
    hang?: boolean;
    requests: { url: string; init: RequestInit }[];
  }): typeof fetch {
    return (url, init) => {
      const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      opts.requests.push({ url: href, init: init ?? {} });
      if (opts.hang) {
        return new Promise((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      if (href.startsWith(GMGN_SEARCH_URL)) {
        const q = decodeURIComponent(href.slice(href.indexOf("?q=") + 3));
        const coins = Array.isArray(opts.coins) ? opts.coins : (opts.coins?.[q] ?? []);
        const body = JSON.stringify({ code: 0, data: { coins, wallets: [] } });
        return Promise.resolve(new Response(body, { status: opts.searchStatus ?? 200 }));
      }
      return Promise.resolve(
        new Response(WEBP, { status: opts.logoStatus ?? 200, headers: { "content-type": "image/webp" } }),
      );
    };
  }

  it("searches every handle, downloads the best logo, keeps a copy, and labels the source", async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const coins = {
      jensenhuang: [coin({ name: "Jensen Huang", ath_market_cap: 50_000 })],
      jensen: [
        coin({ name: "Jensen Huang Coin" }),
        coin({ name: "Leather Man", symbol: "JENSEN", ath_market_cap: 9e9 }),
      ],
    };
    const finder = new GmgnLogoFinder(dir, log, 25_000, 5000, fakeFetch({ coins, requests }));
    const image = await finder.findLogo(idea, "tweet 42");
    expect(image).toMatchObject({ mime: "image/webp", filename: "tweet-42.webp", source: "reused" });
    expect(image?.bytes).toEqual(WEBP);
    expect(requests.map((r) => r.url)).toEqual([
      `${GMGN_SEARCH_URL}?q=jensen`,
      `${GMGN_SEARCH_URL}?q=jensenhuang`,
      `${GMGN_SEARCH_URL}?q=huang`,
      `${GMGN_SEARCH_URL}?q=jhh`,
      `${GMGN_SEARCH_URL}?q=leather`,
      "https://gmgn.ai/external-res/JensenHuangCoin_v2.webp",
    ]);
    const headers = requests[0]?.init.headers as Record<string, string>;
    expect(headers["User-Agent"]).toBe(BROWSER_USER_AGENT);
    expect(headers["Referer"]).toBe("https://gmgn.ai/");
    expect(await readFile(join(dir, "images", "reused", "tweet-42.webp"))).toEqual(Buffer.from(WEBP));
  });

  it("names the coin it would copy from without downloading the logo", async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const coins = [coin({ name: "Jensen Huang", ath_market_cap: 50_000, holder_count: 321 })];
    const finder = new GmgnLogoFinder(dir, log, 25_000, 5000, fakeFetch({ coins, requests }));
    expect(await finder.findMatch(idea, "m1")).toEqual({
      chain: "sol",
      address: "addr-Jensen Huang",
      name: "Jensen Huang",
      symbol: "JENSENHUANG",
      logoUrl: "https://gmgn.ai/external-res/JensenHuang_v2.webp",
      tier: "name",
      athMarketCap: 50_000,
      holders: 321,
    });
    expect(requests.every((r) => r.url.startsWith(GMGN_SEARCH_URL))).toBe(true);

    const nothing = new GmgnLogoFinder(dir, log, 25_000, 5000, fakeFetch({ coins: [], requests: [] }));
    expect(await nothing.findMatch(idea, "m2")).toBeUndefined();
    const blocked = new GmgnLogoFinder(dir, log, 25_000, 5000, fakeFetch({ searchStatus: 403, requests: [] }));
    expect(await blocked.findMatch(idea, "m3")).toBeUndefined();
  });

  it("returns undefined without downloading when nothing qualifies", async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const coins = [coin({ name: "Jensen Huang", ath_market_cap: 1_000 }), coin({ name: "Nvidia" })];
    const finder = new GmgnLogoFinder(dir, log, 25_000, 5000, fakeFetch({ coins, requests }));
    expect(await finder.findLogo(idea, "1")).toBeUndefined();
    expect(requests.every((r) => r.url.startsWith(GMGN_SEARCH_URL))).toBe(true);
  });

  it("swallows a blocked search, a failed download, and a timeout", async () => {
    const blocked = new GmgnLogoFinder(dir, log, 25_000, 5000, fakeFetch({ searchStatus: 403, requests: [] }));
    expect(await blocked.findLogo(idea, "2")).toBeUndefined();

    const coins = [coin({ name: "Jensen Huang" })];
    const noLogo = new GmgnLogoFinder(dir, log, 25_000, 5000, fakeFetch({ coins, logoStatus: 403, requests: [] }));
    expect(await noLogo.findLogo(idea, "3")).toBeUndefined();

    const started = Date.now();
    const slow = new GmgnLogoFinder(dir, log, 25_000, 50, fakeFetch({ hang: true, requests: [] }));
    expect(await slow.findLogo(idea, "4")).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
