import type { Logger } from "../logger.js";
import type { DashboardStore } from "./store.js";

export const ETH_PRICE_URL = "https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd";

/**
 * Best-effort ETH/USD price for converting gas into dollars. Cached for `ttlMs`; when the source is down the last
 * good price from the store is used, and if there never was one the caller gets null and shows ETH only.
 */
export class EthUsdSource {
  private inflight: Promise<number | null> | undefined;

  constructor(
    private readonly store: DashboardStore,
    private readonly log: Logger,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly ttlMs = 5 * 60_000,
    private readonly url = ETH_PRICE_URL,
  ) {}

  async get(): Promise<number | null> {
    const cached = this.store.ethUsd;
    if (cached && Date.now() - Date.parse(cached.fetchedAt) < this.ttlMs) return cached.price;
    if (!this.inflight) {
      this.inflight = this.refresh(cached?.price ?? null).finally(() => {
        this.inflight = undefined;
      });
    }
    return this.inflight;
  }

  private async refresh(fallback: number | null): Promise<number | null> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await this.fetchImpl(this.url, { signal: ctrl.signal, headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`ETH price request failed (${res.status})`);
      const body = (await res.json()) as { ethereum?: { usd?: unknown } };
      const price = body.ethereum?.usd;
      if (typeof price !== "number" || !(price > 0)) throw new Error("ETH price response had no usd number");
      this.store.setEthUsd(price);
      return price;
    } catch (err) {
      this.log.warn({ err: (err as Error).message }, "ETH price lookup failed; using last known price");
      return fallback;
    } finally {
      clearTimeout(t);
    }
  }
}
