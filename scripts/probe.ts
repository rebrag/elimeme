/**
 * Read-only probe of the external dependencies. Needs no .env:
 * RPC + launch factory reads, the long.xyz assets endpoint, and whether Privy's SIWE init
 * hands out a nonce to a throwaway wallet (i.e. no captcha gate). Nothing is signed or created.
 *   npx tsx scripts/probe.ts
 */
import { randomUUID } from "node:crypto";
import { createPublicClient, http } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { robinhoodChain } from "../src/long/chain.js";
import { LaunchFactory } from "../src/long/factory.js";
import { LongApi } from "../src/long/api.js";
import {
  BROWSER_USER_AGENT,
  KNOWN_ASSET_ADDRESS,
  LONG_APP_ORIGIN,
  PRIVY_API_URL,
  PRIVY_APP_ID,
} from "../src/long/constants.js";

const client = createPublicClient({ chain: robinhoodChain, transport: http() });
const t0 = Date.now();
const [chainId, block] = await Promise.all([client.getChainId(), client.getBlockNumber()]);
console.log("rpc", { chainId, block: block.toString(), ms: Date.now() - t0 });

const factory = new LaunchFactory(client);
const t1 = Date.now();
const avail = await factory.availability(["AI", "ZZQXWVUT", "NVY"]);
console.log("factory availability", Object.fromEntries(avail), { ms: Date.now() - t1 });
console.log("factory record AI", await factory.getTickerRecord("AI"));

const api = new LongApi();
const t2 = Date.now();
console.log("long api assets", await api.getAsset(KNOWN_ASSET_ADDRESS), { ms: Date.now() - t2 });

const throwaway = privateKeyToAccount(generatePrivateKey());
const t3 = Date.now();
const init = await fetch(`${PRIVY_API_URL}/api/v1/siwe/init`, {
  method: "POST",
  headers: {
    "privy-app-id": PRIVY_APP_ID,
    "privy-client": "react-auth:2.0.0",
    "privy-ca-id": randomUUID(),
    "User-Agent": BROWSER_USER_AGENT,
    Origin: LONG_APP_ORIGIN,
    Referer: `${LONG_APP_ORIGIN}/`,
    "Content-Type": "application/json",
    Accept: "application/json",
  },
  body: JSON.stringify({ address: throwaway.address }),
});
const initBody = (await init.json()) as { nonce?: string; error?: string };
console.log("privy siwe/init", init.status, initBody.nonce ? "nonce ok (no captcha)" : initBody, {
  ms: Date.now() - t3,
});
