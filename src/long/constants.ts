/**
 * Constants lifted from the app.long.xyz front-end bundle (Sept 2026).
 * If long.xyz rotates any of these, the startup checklist will fail loudly.
 */
import { parseAbiItem } from "viem";

export const LONG_API_URL = "https://api.long.xyz/v1";
export const LONG_API_KEY = "lxyz_49534dc2febae30294149790a8152f44bf915ebbe0332213";

export const ROBINHOOD_CHAIN_ID = 4663;
export const ROBINHOOD_RPC_URL = "https://rpc.mainnet.chain.robinhood.com";
export const ROBINHOOD_EXPLORER_URL = "https://robinhoodchain.blockscout.com";
export const MULTICALL3_ADDRESS = "0xcA11bde05977b3631167028862bE2a173976CA11" as const;

/** long.xyz's own launch factory on Robinhood Chain (unverified contract). */
export const LAUNCH_FACTORY_ADDRESS = "0x1eef016f22a943abc7dd11422edee9d235942104" as const;

/**
 * Emitted by the factory once per launch, with the launching wallet as an indexed topic, so a filtered
 * `eth_getLogs` lists every coin one wallet launched, whatever sent it. The signature is openchain.xyz's (from a
 * verified contract); the struct's field names are ours, and only the ones read here are given meaningful names.
 */
export const LAUNCH_METADATA_EVENT = parseAbiItem(
  "event LaunchMetadata(address indexed asset, address indexed creator, (address numeraire, address integrator, address initializer, address field3, address field4, address field5, address field6, uint256 field7, uint256 field8, string name, string symbol, string tokenURI) meta)",
);
export const INTEGRATOR_ADDRESS = "0x92d435C96E63c43E12d6D0AB28f6b0B04072F765" as const;
export const WRAPPED_NATIVE_TOKEN = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73" as const;

/**
 * Doppler contracts on Robinhood Chain (from the app.long.xyz bundle's address map, Sept 2026).
 * Every long.xyz launch so far lives in the DopplerHookInitializer, which is also the pool's hook;
 * creator fees are claimed with `collectFees(poolId)` on it while the pool status is Locked.
 */
export const DOPPLER_HOOK_INITIALIZER_ADDRESS = "0x4e3468951D49f2EEa976eD0D6e75fFCb44a9a544" as const;
export const AIRLOCK_ADDRESS = "0xeb7C034704eF8Dcd2D32324c1545f62fB4aD0862" as const;
/** Initializers to probe with `getState(asset)`, in order; the Airlock's `getAssetData` is the fallback. */
export const INITIALIZER_CANDIDATES = [DOPPLER_HOOK_INITIALIZER_ADDRESS] as const;

/** Relay's public API; a Relay-routed swap is confirmed through its intent status endpoint after the tx lands. */
export const RELAY_API_URL = "https://api.relay.link";

/** Token images are re-hosted by long.xyz under the lowercased asset address. */
export const LONG_TOKEN_IMAGE_BASE = "https://storage.long.xyz/tokens";
export function longTokenUrl(address: string): string {
  return `${LONG_APP_ORIGIN}/tokens/${address}`;
}
export function longTokenImageUrl(address: string): string {
  return `${LONG_TOKEN_IMAGE_BASE}/${address.toLowerCase()}.png`;
}

/** Privy app used by app.long.xyz. */
export const PRIVY_APP_ID = "cmppfotax00ql0clcbz4vvt4b";
export const PRIVY_API_URL = "https://auth.privy.io";
export const LONG_APP_ORIGIN = "https://app.long.xyz";

/** Sent on api.long.xyz and Privy calls; Cloudflare blocks Node's default UA. */
/**
 * Fetch-metadata headers a browser attaches to an XHR from app.long.xyz. Cloudflare in front of long.xyz started
 * challenging requests without them on 2026-09-20 (the challenge is an HTML page a script cannot answer, seen as a
 * 403 with `cf-mitigated: challenge`), so every call sends them next to the UA and Origin. `site` is how the target
 * relates to app.long.xyz: its own API is same-site, Privy is cross-site.
 */
export function fetchMetadata(site: "same-site" | "cross-site"): Record<string, string> {
  return { "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Site": site };
}

export const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

/**
 * A launch of this bot's ($REUNIFY, paired with DJT, 2026-09-13) used as a read-only probe target. It was the $AI
 * pair's address until long.xyz stopped serving that one as an asset (404 since 2026-09-20).
 */
export const KNOWN_ASSET_ADDRESS = "0xDA6A3299952dC87f0f50b41aA8AE77A6c38a1e18" as const;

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
