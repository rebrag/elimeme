import { createPublicClient, createWalletClient, defineChain, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { MULTICALL3_ADDRESS, ROBINHOOD_CHAIN_ID, ROBINHOOD_EXPLORER_URL, ROBINHOOD_RPC_URL } from "./constants.js";

export const robinhoodChain = defineChain({
  id: ROBINHOOD_CHAIN_ID,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [ROBINHOOD_RPC_URL] } },
  blockExplorers: { default: { name: "Robinhood Chain Explorer", url: ROBINHOOD_EXPLORER_URL } },
  contracts: { multicall3: { address: MULTICALL3_ADDRESS } },
});

export function createClients(privateKey: Hex, rpcUrl: string = ROBINHOOD_RPC_URL) {
  const account = privateKeyToAccount(privateKey);
  const transport = http(rpcUrl, { batch: true, timeout: 15_000 });
  const publicClient = createPublicClient({ chain: robinhoodChain, transport });
  const walletClient = createWalletClient({ chain: robinhoodChain, transport, account });
  return { account, publicClient, walletClient };
}

export type Clients = ReturnType<typeof createClients>;
