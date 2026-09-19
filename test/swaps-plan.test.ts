import { describe, expect, it } from "vitest";
import { decodeFunctionData, erc20Abi, getAddress } from "viem";
import { BestQuoteSchema, planSwap, UnsupportedQuoteError } from "../src/long/swaps.js";

const USER = "0xD4A2F1679EAC382f13068d2e0b47D37FFc94B13F";
const ANTH = "0x1937caD42b17D43bB2b347ce16d5288887C46c33";
const VIBEM = "0xd14d27f107259d0f7938c728feef06a18a211e18";
const RIALTO_ROUTER = "0xc94135b63772b91d79d0a2daab2a8801f32359bd";
const RELAY_ROUTER = "0xccc88a9d1b4ed6b0eaba998850414b24f1c315be";

/** Trimmed from a real `POST /swap-quote/best` answer where Rialto won (Sept 2026). */
const rialto = {
  provider: "rialto",
  rialto: {
    quoteId: "6323661d-38d6-410b-bee0-b52b96d7586c",
    settlement: "allowance",
    tx: { to: RIALTO_ROUTER, data: "0x77963966aa", value: "0", estimatedGas: "480000" },
    approvalRequired: true,
    buyAmount: "1331806353137235",
    minBuyAmount: "1318488289605862",
    sellAmount: "3131242197076068080",
    buyTokenDecimals: 18,
    approval: { token: ANTH, spender: RIALTO_ROUTER, currentAllowance: "0", amount: "3131242197076068080" },
  },
  display: { amountOut: "1331806353137235", minAmountOut: "1318488289605862", currencyOutDecimals: 18 },
  comparison: { relay: { ok: true, buyAmount: "1329793876321132" }, deltaBps: 15 },
};

/** Trimmed from a real answer where Relay won: an approval step, then the swap, then a status check. */
const relay = {
  provider: "relay",
  relay: {
    requestId: "0x178983633476669a8697bdb3b32e88170f976aef80b3c8dd8aa57fd95fbbe0f9",
    steps: [
      {
        id: "approve",
        action: "Confirm transaction in your wallet",
        kind: "transaction",
        items: [
          {
            status: "incomplete",
            data: { from: USER, to: VIBEM, data: "0x095ea7b3bb", value: "0", chainId: 4663, gas: "63783" },
          },
        ],
      },
      {
        id: "swap",
        kind: "transaction",
        items: [
          {
            status: "incomplete",
            data: { from: USER, to: RELAY_ROUTER, data: "0xf9e4bab4cc", value: "0", chainId: 4663 },
            check: { endpoint: "/intents/status/v3?requestId=0x1789", method: "GET" },
          },
        ],
      },
    ],
    details: {
      currencyOut: { amount: "1116183419550154", amountUsd: "2.954727", minimumAmount: "1105004985379909" },
      totalImpact: { usd: "0.064191", percent: "2.22" },
    },
  },
  display: { amountOut: "1116183419550154", minAmountOut: "1105004985379909", totalImpactPercent: "2.22" },
};

describe("planSwap", () => {
  it("turns a Rialto quote into an ERC-20 approval followed by the router call", () => {
    const plan = planSwap(BestQuoteSchema.parse(rialto));
    expect(plan.provider).toBe("rialto");
    expect(plan.requestId).toBeNull();
    expect(plan.amountOut).toBe(1331806353137235n);
    expect(plan.minAmountOut).toBe(1318488289605862n);
    expect(plan.txs.map((t) => t.kind)).toEqual(["approve", "swap"]);
    const approve = plan.txs[0]!;
    expect(approve.to).toBe(getAddress(ANTH));
    const decoded = decodeFunctionData({ abi: erc20Abi, data: approve.data });
    expect(decoded.functionName).toBe("approve");
    expect(decoded.args).toEqual([getAddress(RIALTO_ROUTER), 3131242197076068080n]);
    expect(plan.txs[1]).toEqual({ kind: "swap", to: getAddress(RIALTO_ROUTER), data: "0x77963966aa", value: 0n });
  });

  it("skips the approval when the router already has an allowance", () => {
    const quote = { ...rialto, rialto: { ...rialto.rialto, approvalRequired: false } };
    const plan = planSwap(BestQuoteSchema.parse(quote));
    expect(plan.txs.map((t) => t.kind)).toEqual(["swap"]);
  });

  it("reads 0x quotes through the same shape", () => {
    const quote = { ...rialto, provider: "zeroex", zeroex: rialto.rialto, rialto: undefined };
    const plan = planSwap(BestQuoteSchema.parse(quote));
    expect(plan.provider).toBe("zeroex");
    expect(plan.txs).toHaveLength(2);
  });

  it("sends Relay steps in order and keeps the request id for the status check", () => {
    const plan = planSwap(BestQuoteSchema.parse(relay));
    expect(plan.provider).toBe("relay");
    expect(plan.requestId).toBe(relay.relay.requestId);
    expect(plan.amountOut).toBe(1116183419550154n);
    expect(plan.minAmountOut).toBe(1105004985379909n);
    expect(plan.priceImpactPct).toBe(2.22);
    expect(plan.txs).toEqual([
      { kind: "approve", to: getAddress(VIBEM), data: "0x095ea7b3bb", value: 0n },
      { kind: "swap", to: getAddress(RELAY_ROUTER), data: "0xf9e4bab4cc", value: 0n },
    ]);
  });

  it("drops Relay items that are already complete", () => {
    const steps = structuredClone(relay.relay.steps);
    steps[0]!.items[0]!.status = "complete";
    const plan = planSwap(BestQuoteSchema.parse({ ...relay, relay: { ...relay.relay, steps } }));
    expect(plan.txs.map((t) => t.kind)).toEqual(["swap"]);
  });

  it("refuses quotes the hot wallet cannot execute", () => {
    const signature = structuredClone(relay);
    signature.relay.steps[1]!.kind = "signature";
    expect(() => planSwap(BestQuoteSchema.parse(signature))).toThrow(UnsupportedQuoteError);
    expect(() => planSwap(BestQuoteSchema.parse({ provider: "kyber", display: {} }))).toThrow(/unknown swap provider/);
    const noApproval = { ...rialto, rialto: { ...rialto.rialto, approval: undefined } };
    expect(() => planSwap(BestQuoteSchema.parse(noApproval))).toThrow(/approval/);
  });
});
