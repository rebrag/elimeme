/**
 * Shows the hot wallet, its balance, Privy session state, and the launch log.
 *   npm run status
 *   npm run status -- --all   (every recorded launch, not just the last 20)
 */
import { formatEther } from "viem";
import { buildApp } from "../src/app.js";
import { describeEstimate, estimateLaunch, rulesCostFromConfig } from "../src/config/pricing.js";
import { formatVersion } from "../src/config/version.js";
import { ROBINHOOD_EXPLORER_URL } from "../src/long/constants.js";

const app = await buildApp();
const { clients, store, env } = app;
const wei = await clients.publicClient.getBalance({ address: clients.account.address });

const settings = app.settings.current;
console.log(
  `mode:      ${app.effectiveMode()} (settings.json rev ${settings.revision} asks for ${settings.mode}; LIVE=${env.LIVE})`,
);
console.log(`decides:   pair ${settings.pairSource}, ticker ${settings.tickerSource}, name ${settings.nameSource}`);
console.log(
  `images:    ${settings.imageSource === "rules" ? "per rule" : `every rule: ${settings.imageSource}`}, on a gmgn miss: ${settings.reuseMissPolicy}`,
);
console.log(`credits:   ${describeEstimate(estimateLaunch(settings, rulesCostFromConfig(app.rules)))}`);
console.log(`build:     ${formatVersion(app.version)}`);
console.log(`wallet:    ${clients.account.address}`);
console.log(`balance:   ${formatEther(wei)} ETH on Robinhood Chain`);
console.log(`explorer:  ${ROBINHOOD_EXPLORER_URL}/address/${clients.account.address}`);
console.log(`long.xyz:  https://app.long.xyz/profile (connect this wallet to see launches and claimable fees)`);
console.log(`rules:     ${app.rules.rules.map((r) => `${r.id}`).join(", ")}`);

const all = process.argv.includes("--all");
const launches = all ? store.launches : store.launches.slice(-20);
console.log(`\nlaunches:  ${store.launches.length} recorded${all ? "" : " (showing last 20)"}`);
for (const l of launches) {
  const when = l.finishedAt.replace("T", " ").slice(0, 19);
  const tag = l.error ? "FAILED " : l.dryRun ? "DRY-RUN" : "LIVE   ";
  console.log(
    `\n[${tag}] ${when}  @${l.handle}  ${l.pairSymbol}  ${l.name || "-"} ($${l.ticker || "-"})  ${l.elapsedMs}ms`,
  );
  console.log(`  tweet:  ${l.tweetUrl}`);
  if (l.tokenAddress) console.log(`  token:  https://app.long.xyz/tokens/${l.tokenAddress}`);
  if (l.txHash) console.log(`  tx:     ${ROBINHOOD_EXPLORER_URL}/tx/${l.txHash}`);
  if (l.error) console.log(`  error:  ${l.error}`);
}
await store.flush();
