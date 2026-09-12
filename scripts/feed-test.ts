/**
 * Connects to the j7tracker feed with J7_JWT, prints what arrives, and exits.
 * No Privy login, no wallet, no launches. Raw events are captured to test/fixtures/captured/.
 *   npm run feed-test -- --seconds 60
 */
import { join } from "node:path";
import { loadEnv } from "../src/config/env.js";
import { J7Feed } from "../src/feed/j7tracker.js";
import { logger } from "../src/logger.js";

const i = process.argv.indexOf("--seconds");
const seconds = i >= 0 ? Number(process.argv[i + 1]) : 60;
const env = loadEnv();
if (!env.J7_JWT) {
  console.error("J7_JWT is not set in .env");
  process.exit(2);
}

const feed = new J7Feed(
  {
    url: env.J7_SOCKET_URL,
    jwt: env.J7_JWT,
    path: process.env["J7_SOCKET_PATH"],
    tweetEvents: process.env["J7_TWEET_EVENTS"]
      ?.split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    captureDir: join("test", "fixtures", "captured"),
    captureLimit: 100,
  },
  logger.child({ level: "trace" }),
);

let tweets = 0;
let connected = false;
feed.on("connected", () => {
  connected = true;
  console.log(`connected to ${env.J7_SOCKET_URL}; listening ${seconds}s for tweets...`);
});
feed.on("error", (err) => console.log(`connect error: ${err.message}`));
feed.on("tweet", (t) => {
  tweets += 1;
  console.log(`TWEET @${t.authorHandle} [${t.kind}] media=${t.mediaUrls.length}: ${t.text.slice(0, 100)}`);
});

feed.connect();
setTimeout(() => {
  feed.disconnect();
  console.log(`done: connected=${connected} tweets=${tweets}. Raw events in test/fixtures/captured/`);
  process.exit(connected ? 0 : 1);
}, seconds * 1000);
