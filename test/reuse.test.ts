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
  gmgnCoinUrl,
  match,
  matchTier,
  normalizeName,
  parseSearch,
  rankCandidates,
  rejectReason,
  searchQueries,
  searchWord,
  tokens,
  type GmgnCoin,
  type MatchTarget,
} from "../src/brain/reuse.js";
import { keepsWholeTicker } from "../src/config/ticker-suffixes.js";
import { BROWSER_USER_AGENT } from "../src/long/constants.js";
import { tickerCandidates } from "../src/long/factory.js";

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
  candidates: [
    { ticker: "JENSEN", name: "Jensen Huang", imagePrompt: "A cartoon in a leather jacket" },
    { ticker: "HUANG", name: "Huang Dynasty", imagePrompt: "A dynasty of GPUs" },
    { ticker: "JHH", name: "JHH Forever", imagePrompt: "Initials on a jacket" },
    { ticker: "LEATHER", name: "Jacket Wearer", imagePrompt: "A jacket" },
  ],
  keyword: "leather jacket",
};
const TICKERS = idea.candidates.map((c) => c.ticker);
/** Every candidate free on chain, suffixed variants included. */
const target: MatchTarget = { candidates: idea.candidates, free: tickerCandidates(TICKERS) };
/** Only these are free. */
const only = (free: string[]): MatchTarget => ({ candidates: idea.candidates, free });

describe("name normalisation", () => {
  it("lowercases, strips diacritics, a leading $ and punctuation", () => {
    expect(normalizeName("$Jensen  Huáng!")).toBe("jensen huang");
    expect(compact("Jensen-Huang")).toBe("jensenhuang");
  });
  it("drops stopwords from token sets", () => {
    expect(tokens("The Jensen Huang Coin")).toEqual(["jensen", "huang"]);
  });
});

describe("match", () => {
  it("matches a candidate's exact name or a symbol equal to it, naming that candidate's free ticker", () => {
    expect(match(target, coin({ name: "jensen huang" }))).toEqual({ tier: "name", ticker: "JENSEN", candidate: 0 });
    expect(matchTier(target, coin({ name: "Something", symbol: "JensenHuang" }))).toBe("name");
    expect(match(target, coin({ name: "Huang Dynasty" }))).toEqual({ tier: "name", ticker: "HUANG", candidate: 1 });
  });
  it("accepts a name that nests the candidate's words when they cover more than half", () => {
    expect(matchTier(target, coin({ name: "Jensen Huang Coin" }))).toBe("name");
    expect(matchTier(target, coin({ name: "Jensen Huang Leather Jacket Club" }))).toBeUndefined();
  });
  it("rejects a partial overlap and a one-word candidate that is only contained", () => {
    expect(matchTier(target, coin({ name: "Huang Empire", symbol: "HE" }))).toBeUndefined();
    const truck: MatchTarget = { candidates: [{ ticker: "TRUCK", name: "Cybertruck" }], free: ["TRUCK"] };
    expect(matchTier(truck, coin({ name: "Pink Cybertruck" }))).toBeUndefined();
  });
  it("takes a same-name coin only through a free ticker of its candidate, a suffixed one included", () => {
    expect(match(only(["HUANG", "JHH"]), coin({ name: "Jensen Huang" }))).toBeUndefined();
    expect(match(only(["JENSENX", "JHH"]), coin({ name: "Jensen Huang" }))).toEqual({
      tier: "name",
      ticker: "JENSENX",
      candidate: 0,
    });
    expect(match(only(["HUANGIO"]), coin({ name: "Huang Dynasty", symbol: "DYN" }))).toEqual({
      tier: "name",
      ticker: "HUANGIO",
      candidate: 1,
    });
  });
  it("falls back to a free ticker of at least three letters, naming the one the launch must take", () => {
    expect(match(target, coin({ name: "Leather Man", symbol: "JENSEN" }))).toEqual({
      tier: "ticker",
      ticker: "JENSEN",
      candidate: 0,
    });
    expect(match(target, coin({ name: "Leather Man", symbol: "JHH" }))).toEqual({
      tier: "ticker",
      ticker: "JHH",
      candidate: 2,
    });
    const short: MatchTarget = { candidates: [{ ticker: "CT", name: "Cybertruck" }], free: ["CT"] };
    expect(match(short, coin({ name: "Cat", symbol: "CT" }))).toBeUndefined();
  });
  it("never matches a symbol whose ticker is taken on chain", () => {
    const taken = only(["HUANG", "LEATHER"]);
    expect(match(taken, coin({ name: "Leather Man", symbol: "JENSEN" }))).toBeUndefined();
    expect(match(taken, coin({ name: "Leather Man", symbol: "HUANG" }))).toEqual({
      tier: "ticker",
      ticker: "HUANG",
      candidate: 1,
    });
  });
  it("matches a suffixed free ticker only against that exact symbol", () => {
    const suffixed: MatchTarget = { candidates: [{ ticker: "LONG", name: "Long Story" }], free: ["LONGX"] };
    expect(match(suffixed, coin({ name: "Longer", symbol: "LONG" }))).toBeUndefined();
    expect(match(suffixed, coin({ name: "Longer", symbol: "LONGX" }))).toEqual({
      tier: "ticker",
      ticker: "LONGX",
      candidate: 0,
    });
  });
  it("searches each candidate's ticker word then its name run together, once each", () => {
    expect(searchQueries(idea)).toEqual([
      "jensen",
      "jensenhuang",
      "huang",
      "huangdynasty",
      "jhh",
      "jhhforever",
      "leather",
      "jacketwearer",
    ]);
    expect(
      searchQueries({
        candidates: [
          { name: "Jensen", ticker: "JENSEN" },
          { name: "jensen", ticker: "JJ" },
        ],
      }),
    ).toEqual(["jensen"]);
    expect(searchQueries({ candidates: [{ name: "Did It Again", ticker: "DIDITAGAIN" }] })).toEqual([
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
    const ranked = rankCandidates(target, coins, 25_000);
    expect(ranked.map((r) => [r.coin.name, r.tier, r.ticker, r.candidate, r.ath])).toEqual([
      ["Jensen Huang Coin", "name", "JENSEN", 0, 900_000],
      ["JENSEN HUANG", "name", "JENSEN", 0, 400_000],
      ["Jensen Huang", "name", "JENSEN", 0, 30_000],
      ["Leather Jacket", "ticker", "JENSEN", 0, 5_000_000],
    ]);
  });
  it("drops a ticker match once that ticker is taken on chain, and moves a same-name coin to a suffixed one", () => {
    const ranked = rankCandidates(only(["HUANG", "JHH", "JENSENAI"]), coins, 25_000);
    expect(ranked.map((r) => [r.coin.name, r.ticker])).toEqual([
      ["Jensen Huang Coin", "JENSENAI"],
      ["JENSEN HUANG", "JENSENAI"],
      ["Jensen Huang", "JENSENAI"],
    ]);
    expect(rejectReason(only(["HUANG"]), coins[2]!, 25_000)).toBe("no-match");
    expect(rejectReason(only(["HUANG"]), coins[1]!, 25_000)).toBe("no-match");
  });
  it("explains each rejection", () => {
    expect(rejectReason(target, coins[3]!, 25_000)).toBe("no-logo");
    expect(rejectReason(target, coins[4]!, 25_000)).toBe("honeypot");
    expect(rejectReason(target, coins[5]!, 25_000)).toBe("below-ath");
    expect(rejectReason(target, coins[8]!, 25_000)).toBe("no-match");
    expect(rejectReason(target, coins[0]!, 25_000)).toBeUndefined();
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

  const ALL_QUERIES = searchQueries(idea);
  /** The idea with every candidate free on chain. */
  const allFree = { ...idea, free: Promise.resolve(target.free) };

  it("searches every handle, downloads the best logo, keeps a copy, and says what it borrowed", async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const coins = {
      jensenhuang: [coin({ name: "Jensen Huang", ath_market_cap: 50_000 })],
      jensen: [
        coin({ name: "Jensen Huang Coin", holder_count: 321 }),
        coin({ name: "Leather Man", symbol: "JENSEN", ath_market_cap: 9e9 }),
      ],
    };
    const finder = new GmgnLogoFinder(dir, log, 25_000, 5000, fakeFetch({ coins, requests }));
    const found = await finder.findLogo(allFree, "tweet 42");
    expect(found.image).toMatchObject({ mime: "image/webp", filename: "tweet-42.webp", source: "reused" });
    expect(found.image?.bytes).toEqual(WEBP);
    expect(found.queries).toEqual(ALL_QUERIES);
    expect(found.borrowed).toEqual({
      chain: "sol",
      address: "addr-Jensen Huang Coin",
      name: "Jensen Huang Coin",
      symbol: "JENSENHUANGCOIN",
      tier: "name",
      ticker: "JENSEN",
      athMarketCapUsd: 100_000,
      holders: 321,
      logoUrl: "https://gmgn.ai/external-res/JensenHuangCoin_v2.webp",
    });
    expect(requests.map((r) => r.url)).toEqual([
      ...ALL_QUERIES.map((q) => `${GMGN_SEARCH_URL}?q=${q}`),
      "https://gmgn.ai/external-res/JensenHuangCoin_v2.webp",
    ]);
    const headers = requests[0]?.init.headers as Record<string, string>;
    expect(headers["User-Agent"]).toBe(BROWSER_USER_AGENT);
    expect(headers["Referer"]).toBe("https://gmgn.ai/");
    expect(await readFile(join(dir, "images", "reused", "tweet-42.webp"))).toEqual(Buffer.from(WEBP));
  });

  it("takes the ticker from the best coin whose symbol is still free, once every search is out", async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const coins = {
      jensen: [coin({ name: "Leather Man", symbol: "JENSEN", ath_market_cap: 9e9 })],
      huang: [coin({ name: "Huang", ath_market_cap: 60_000 }), coin({ name: "Huang Two", symbol: "HUANG" })],
    };
    // JENSEN is taken on chain. The chain answer arrives after the searches were sent, as in a launch.
    let searchesSentWhenAwaited = -1;
    const free = {
      then: (resolve: (v: string[]) => void) => {
        searchesSentWhenAwaited = requests.length;
        resolve(["HUANG", "JHH", "LEATHER"]);
      },
    } as unknown as Promise<string[]>;
    const finder = new GmgnLogoFinder(dir, log, 25_000, 5000, fakeFetch({ coins, requests }));
    const found = await finder.findLogo({ ...idea, free }, "tweet 43");
    expect(searchesSentWhenAwaited).toBe(ALL_QUERIES.length);
    expect(found.borrowed).toMatchObject({ symbol: "HUANG", name: "Huang Two", tier: "ticker", ticker: "HUANG" });
    expect(found.image?.source).toBe("reused");
    expect(requests.at(-1)?.url).toBe("https://gmgn.ai/external-res/HuangTwo_v2.webp");
  });

  it("returns the words it tried without downloading when nothing qualifies", async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const coins = [coin({ name: "Jensen Huang", ath_market_cap: 1_000 }), coin({ name: "Nvidia" })];
    const finder = new GmgnLogoFinder(dir, log, 25_000, 5000, fakeFetch({ coins, requests }));
    expect(await finder.findLogo(allFree, "1")).toEqual({ queries: ALL_QUERIES, borrowed: null });
    expect(requests.every((r) => r.url.startsWith(GMGN_SEARCH_URL))).toBe(true);
  });

  it("swallows a blocked search, a failed download, a timeout and a failed chain check, still naming the words tried", async () => {
    const miss = { queries: ALL_QUERIES, borrowed: null };
    const blocked = new GmgnLogoFinder(dir, log, 25_000, 5000, fakeFetch({ searchStatus: 403, requests: [] }));
    expect(await blocked.findLogo(allFree, "2")).toEqual(miss);

    const coins = [coin({ name: "Jensen Huang" })];
    const noLogo = new GmgnLogoFinder(dir, log, 25_000, 5000, fakeFetch({ coins, logoStatus: 403, requests: [] }));
    expect(await noLogo.findLogo(allFree, "3")).toEqual(miss);

    const started = Date.now();
    const slow = new GmgnLogoFinder(dir, log, 25_000, 50, fakeFetch({ hang: true, requests: [] }));
    expect(await slow.findLogo(allFree, "4")).toEqual(miss);
    expect(Date.now() - started).toBeLessThan(1000);

    const requests: { url: string; init: RequestInit }[] = [];
    const noChain = new GmgnLogoFinder(dir, log, 25_000, 5000, fakeFetch({ coins, requests }));
    const free = Promise.reject(new Error("multicall failed"));
    expect(await noChain.findLogo({ ...idea, free }, "5")).toEqual(miss);
    expect(requests.every((r) => r.url.startsWith(GMGN_SEARCH_URL))).toBe(true);
  });

  it("links a borrowed coin to its gmgn page", () => {
    expect(gmgnCoinUrl("sol", "So11111111111111111111111111111111111111112")).toBe(
      "https://gmgn.ai/sol/token/So11111111111111111111111111111111111111112",
    );
  });
});
