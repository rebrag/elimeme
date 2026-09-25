/**
 * Shows which existing gmgn.ai coin's logo an `image: reuse` rule would copy for a coin name, and saves it.
 *
 *   npm run find-image -- "Jensen Huang"                       # ranked candidates, winner saved under cache/images/reused/
 *   npm run find-image -- "Did It Again" --ticker DIDITAGAIN --alternates JENSEN,GPUKING   # searches again, diditagain, ...
 *   npm run find-image -- "Jensen Huang" --min-ath 5000 --all  # lower the bar and also list every rejected row
 */
import { join } from "node:path";
import { loadEnv } from "../src/config/env.js";
import { extensionFor, saveImage, slug } from "../src/brain/images.js";
import { GmgnLogoFinder, rankCandidates, rejectReason, type MatchTarget } from "../src/brain/reuse.js";
import { tickerCandidates } from "../src/long/factory.js";
import { logger } from "../src/logger.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function positional(): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a.startsWith("--")) {
      if (a !== "--all") i++;
      continue;
    }
    return a;
  }
  return undefined;
}

async function main(): Promise<void> {
  const name = positional();
  if (!name) {
    console.error(
      'usage: npm run find-image -- "<coin name>" [--ticker <TICKER>] [--alternates A,B,C] [--min-ath <usd>] [--all]',
    );
    process.exitCode = 2;
    return;
  }
  const env = loadEnv();
  const minAth = arg("min-ath") !== undefined ? Number(arg("min-ath")) : env.REUSE_MIN_ATH_MCAP;
  const ticker = (arg("ticker") ?? name.split(/\s+/)[0] ?? "").toUpperCase().replace(/[^A-Z]/g, "");
  const alternates = (arg("alternates") ?? "")
    .split(",")
    .map((a) => a.trim())
    .filter((a) => a.length > 0);
  // The alternates share the name: this probe has one name to search for, a launch has one per candidate.
  const candidates = [ticker, ...alternates].map((t) => ({ ticker: t, name }));
  // No chain access here, so every candidate counts as free; a launch would drop the taken ones first.
  const target: MatchTarget = { candidates, free: tickerCandidates(candidates.map((c) => c.ticker)) };
  const finder = new GmgnLogoFinder(env.CACHE_DIR, logger, minAth, env.REUSE_IMAGE_TIMEOUT_MS);

  const started = Date.now();
  const { queries, coins } = await finder.searchAll({ candidates }, AbortSignal.timeout(env.REUSE_IMAGE_TIMEOUT_MS));
  const ranked = rankCandidates(target, coins, minAth);
  console.log(
    `gmgn returned ${coins.length} distinct coins for ${queries.map((q) => `"${q}"`).join(", ")} in ${Date.now() - started}ms; ` +
      `${ranked.length} eligible (min ATH $${minAth})`,
  );

  if (process.argv.includes("--all")) {
    console.table(
      coins.map((c) => ({
        chain: c.chain,
        name: c.name,
        symbol: c.symbol,
        ath: Math.round(c.ath_market_cap ?? 0),
        mcp: Math.round(c.mcp ?? 0),
        holders: c.holder_count ?? 0,
        rejected: rejectReason(target, c, minAth) ?? "",
        logo: c.logo ?? "",
      })),
    );
  }
  console.table(
    ranked.map((r, i) => ({
      rank: i + 1,
      tier: r.tier,
      ticker: r.ticker,
      chain: r.coin.chain,
      name: r.coin.name,
      symbol: r.coin.symbol,
      ath: Math.round(r.ath),
      mcp: Math.round(r.coin.mcp ?? 0),
      holders: r.coin.holder_count ?? 0,
      logo: r.coin.logo,
    })),
  );

  const winner = ranked[0];
  if (!winner) {
    console.error("no eligible candidate; a launch would fall back to the cached keyword picture");
    process.exitCode = 1;
    return;
  }
  const { bytes, mime } = await finder.download(
    winner.coin.logo!.trim(),
    AbortSignal.timeout(env.REUSE_IMAGE_TIMEOUT_MS),
  );
  const path = join(env.CACHE_DIR, "images", "reused", `find-${slug(name)}.${extensionFor(mime)}`);
  await saveImage(path, bytes);
  console.log(
    `winner: ${winner.coin.name} (${winner.coin.symbol}, ${winner.coin.chain}, ATH $${Math.round(winner.ath)})` +
      `; a launch would take the ticker ${winner.ticker}`,
  );
  console.log(`saved ${bytes.length} bytes (${mime}) -> ${path}`);
}

await main();
