import { describe, expect, it } from "vitest";
import { getAddress } from "viem";
import { loadPairs } from "../src/config/pairs.js";

describe("pairs.json", () => {
  it("loads, has unique symbols, checksummable addresses, and the core stock pairs", async () => {
    const pairs = await loadPairs();
    expect(pairs.length).toBeGreaterThan(50);
    const symbols = pairs.map((p) => p.symbol.toUpperCase());
    expect(new Set(symbols).size).toBe(symbols.length);
    for (const p of pairs) expect(() => getAddress(p.address)).not.toThrow();
    for (const s of ["NVDA", "TSLA", "AAPL", "SPCX", "ETH", "USDG"]) expect(symbols).toContain(s);
    const nvda = pairs.find((p) => p.symbol === "NVDA");
    expect(nvda?.address.toLowerCase()).toBe("0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec");
  });
});
