/**
 * Generates a fresh hot wallet locally and prints the private key once.
 * Paste the key into .env as HOT_WALLET_PRIVATE_KEY, then fund the address with a little ETH on Robinhood Chain.
 *   npm run gen-wallet
 */
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const key = generatePrivateKey();
const account = privateKeyToAccount(key);
console.log(`address:      ${account.address}`);
console.log(`private key:  ${key}`);
console.log("");
console.log("Add to .env:  HOT_WALLET_PRIVATE_KEY=" + key);
console.log("Fund it on Robinhood Chain (chain id 4663) and never reuse this key elsewhere.");
