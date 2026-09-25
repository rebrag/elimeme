import { describe, expect, it } from "vitest";
import { backfillImages, reusePicksFromLog } from "../src/store/backfill-image.js";
import type { LaunchRecord } from "../src/store/state.js";

// Real lines from the bot's log (2026-09-20 and 2026-09-21), before the coin's address was logged.
const INUCLEAR =
  '{"level":30,"time":1789895367749,"pid":40752,"hostname":"rebrag","tweetId":"2101599583864336724","query":["inuclear","nuclearshiba","inuke","dogebomb","missileinu"],"candidates":95,"eligible":4,"pick":{"chain":"sol","name":"The Missileinu","symbol":"MISSILEINU","tier":"ticker","ath":370449610,"holders":2,"logo":"https://gmgn.ai/external-res/f402fbf0ea94674f7140dee76499a79c_v2.webp"},"bytes":1739,"ms":429,"msg":"logo reused"}';
const GREENCHAIN =
  '{"level":30,"time":1789968330622,"pid":20320,"hostname":"rebrag","tweetId":"2101905616688271816","query":["chain","greenchaindoggo"],"candidates":95,"eligible":4,"pick":{"chain":"eth","address":"0xa2cd3d43c775978a96bdbf12d733d5a1ed94fb18","name":"Chain","symbol":"XCN","tier":"ticker","ath":595141551.29,"holders":56415,"logo":"https://gmgn.ai/external-res/4525a962bf607420621c871ec926aaa5_v2.webp"},"bytes":3605,"ms":460,"msg":"logo reused"}';
// A line written after the launch started taking its ticker from the borrowed coin (2026-09-25).
const PHYSIO =
  '{"level":30,"time":1790300000000,"pid":1,"tweetId":"2103312813062262924","query":["long","tickerphysiognomythesis","physio","thesis","view"],"free":["PHYSIO","THESIS","VIEW","LONGX"],"candidates":304,"eligible":2,"pick":{"chain":"sol","address":"phys","name":"Physio","symbol":"PHYSIO","tier":"ticker","ticker":"PHYSIO","ath":80000,"holders":300,"logo":"https://gmgn.ai/external-res/physio_v2.webp"},"bytes":2000,"ms":400,"msg":"logo reused"}';
const MISS =
  '{"level":30,"time":1789968330000,"pid":20320,"tweetId":"5","query":["x"],"candidates":3,"ms":100,"msg":"no reusable logo"}';
const CHOSEN =
  '{"level":30,"time":1789968330000,"pid":20320,"ticker":"GREENCHAIN","imageSource":"reused","msg":"ticker and image chosen"}';

function launch(tweetId: string, over: Partial<LaunchRecord> = {}): LaunchRecord {
  return {
    tweetId,
    tweetUrl: `https://x.com/a/status/${tweetId}`,
    handle: "natan_benish",
    ruleId: "account:natan_benish:AI",
    pairSymbol: "AI",
    name: "Coin",
    ticker: "COIN",
    dryRun: false,
    txHash: "0x1",
    tokenAddress: "0x2",
    startedAt: "2026-09-20T09:09:27.000Z",
    finishedAt: "2026-09-20T09:09:40.000Z",
    elapsedMs: 13000,
    error: null,
    ...over,
  };
}

describe("reusePicksFromLog", () => {
  it("reads reuse hits by tweet id and ignores misses, other lines and junk", () => {
    const picks = reusePicksFromLog(
      ["> tsx src/index.ts", INUCLEAR, MISS, CHOSEN, "{not json", GREENCHAIN, PHYSIO].join("\r\n"),
    );
    expect([...picks.keys()]).toEqual(["2101599583864336724", "2101905616688271816", "2103312813062262924"]);
    expect(picks.get("2101599583864336724")).toEqual({
      mode: "reuse",
      source: "reused",
      reuse: {
        queries: ["inuclear", "nuclearshiba", "inuke", "dogebomb", "missileinu"],
        borrowed: {
          chain: "sol",
          address: null,
          name: "The Missileinu",
          symbol: "MISSILEINU",
          tier: "ticker",
          ticker: null,
          athMarketCapUsd: 370449610,
          holders: 2,
          logoUrl: "https://gmgn.ai/external-res/f402fbf0ea94674f7140dee76499a79c_v2.webp",
        },
      },
    });
    expect(picks.get("2101905616688271816")?.reuse?.borrowed?.address).toBe(
      "0xa2cd3d43c775978a96bdbf12d733d5a1ed94fb18",
    );
  });

  it("keeps the ticker the borrowed coin named once the log carries it", () => {
    const picks = reusePicksFromLog([GREENCHAIN, PHYSIO].join("\n"));
    expect(picks.get("2101905616688271816")?.reuse?.borrowed?.ticker).toBeNull();
    expect(picks.get("2103312813062262924")?.reuse?.borrowed?.ticker).toBe("PHYSIO");
  });
});

describe("backfillImages", () => {
  const picks = reusePicksFromLog([INUCLEAR, GREENCHAIN].join("\n"));

  it("fills successful launches that have none, and only those", () => {
    const kept = { mode: "cached", source: "cached", reuse: null } as const;
    const launches = [
      launch("2101599583864336724", { ticker: "INUCLEAR" }),
      launch("2101905616688271816", { error: "boom", txHash: null }),
      launch("2101905616688271816", { ticker: "GREENCHAIN", image: kept }),
      launch("999"),
    ];
    const { launches: out, filled } = backfillImages(launches, picks);
    expect(filled.map((l) => l.ticker)).toEqual(["INUCLEAR"]);
    expect(out[0]?.image?.reuse?.borrowed?.symbol).toBe("MISSILEINU");
    expect(out[1]?.image).toBeUndefined();
    expect(out[2]?.image).toBe(kept);
    expect(out[3]).toBe(launches[3]);
  });

  it("changes nothing on a second run", () => {
    const once = backfillImages([launch("2101599583864336724")], picks).launches;
    expect(backfillImages(once, picks).filled).toEqual([]);
  });
});
