/**
 * Constants lifted from the app.long.xyz front-end bundle (Sept 2026).
 * If long.xyz rotates any of these, the startup checklist will fail loudly.
 */
export const LONG_API_URL = "https://api.long.xyz/v1";
export const LONG_API_KEY = "lxyz_49534dc2febae30294149790a8152f44bf915ebbe0332213";

export const ROBINHOOD_CHAIN_ID = 4663;
export const ROBINHOOD_RPC_URL = "https://rpc.mainnet.chain.robinhood.com";
export const ROBINHOOD_EXPLORER_URL = "https://robinhoodchain.blockscout.com";
export const MULTICALL3_ADDRESS = "0xcA11bde05977b3631167028862bE2a173976CA11" as const;

/** long.xyz's own launch factory on Robinhood Chain (unverified contract). */
export const LAUNCH_FACTORY_ADDRESS = "0x1eef016f22a943abc7dd11422edee9d235942104" as const;
export const INTEGRATOR_ADDRESS = "0x92d435C96E63c43E12d6D0AB28f6b0B04072F765" as const;
export const WRAPPED_NATIVE_TOKEN = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73" as const;

/** Privy app used by app.long.xyz. */
export const PRIVY_APP_ID = "cmppfotax00ql0clcbz4vvt4b";
export const PRIVY_API_URL = "https://auth.privy.io";
export const LONG_APP_ORIGIN = "https://app.long.xyz";

/** Sent on api.long.xyz and Privy calls; Cloudflare blocks Node's default UA. */
export const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

/** A known long.xyz launch ($AI, paired with NVDA) used as a read-only probe target. */
export const KNOWN_ASSET_ADDRESS = "0x2e8c31162b855a2ffa90f6f8634643ad6f111e18" as const;

/** Ticker rule enforced by the app before prepare-launch. */
export const TICKER_REGEX = /^[A-Z]{1,15}$/;
export const TICKER_MAX_LEN = 15;

export const LAUNCH_FACTORY_ABI = [
  {
    type: "function",
    name: "isTickerAvailable",
    stateMutability: "view",
    inputs: [{ name: "ticker", type: "string" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "getTickerRecord",
    stateMutability: "view",
    inputs: [{ name: "ticker", type: "string" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "token", type: "address" },
          { name: "deployedAt", type: "uint48" },
          { name: "reservedUntil", type: "uint48" },
        ],
      },
    ],
  },
] as const;
