/**
 * Startup checklist without connecting to the feed.
 *   npm run check            -> rpc, wallet, factory, long api, images (no Privy login)
 *   npm run check -- --privy -> also performs the Privy SIWE login / refresh
 */
import { buildApp, runChecks } from "../src/app.js";

const requirePrivy = process.argv.includes("--privy");
const app = await buildApp();
const results = await runChecks(app, { requirePrivy });
let failed = 0;
for (const r of results) {
  if (!r.ok) failed += 1;
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name.padEnd(10)} ${r.detail}`);
}
await app.store.flush();
process.exit(failed === 0 ? 0 : 1);
