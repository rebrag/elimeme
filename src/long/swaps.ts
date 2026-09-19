import { encodeFunctionData, getAddress, zeroAddress, type Address, type Hex } from "viem";
import { z } from "zod";

/**
 * Selling a token for another through long.xyz's quote router, the way the app's Sell button does.
 *
 * `POST /swap-quote/best` asks Relay, Rialto and 0x for a same-chain quote and returns the best one. The winning
 * provider's payload keeps that provider's own shape, so this module normalizes the three into one `SwapPlan`:
 * the transactions to send in order (an ERC-20 approval when the router needs one, then the swap) plus the
 * quoted output. Nothing here touches the network; `LongApi.bestSwapQuote` fetches and `SwapService` executes.
 */

export const SWAP_PROVIDERS = ["relay", "rialto", "zeroex"] as const;
export type SwapProvider = (typeof SWAP_PROVIDERS)[number];

export interface BestQuoteRequest {
  chainId: number;
  tokenIn: Address;
  tokenOut: Address;
  /** Raw units of `tokenIn`. */
  amount: string;
  user: Address;
  /** 100 == 1%. */
  slippageBps: number;
}

const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((v) => getAddress(v));
const hex = z
  .string()
  .regex(/^0x[0-9a-fA-F]*$/)
  .transform((v) => v as Hex);
const bigStr = z.string().regex(/^\d+$/, "expected an unsigned integer string");
/** Quantities arrive as decimal strings or numbers depending on the provider. */
const bigLike = z
  .union([z.string().regex(/^\d+$/), z.number().int().nonnegative()])
  .nullish()
  .transform((v): string | null => (v === null || v === undefined ? null : String(v)));
const numLike = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((v): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  });

const TxSchema = z
  .object({
    to: address,
    data: hex,
    value: bigLike,
  })
  .loose();

/** Rialto and 0x are pre-normalized by long.xyz into one shape: an optional approval, then a single transaction. */
const DirectQuoteSchema = z
  .object({
    tx: TxSchema,
    approvalRequired: z.boolean().nullish(),
    approval: z
      .object({ token: address, spender: address, amount: bigStr, currentAllowance: bigStr.nullish() })
      .loose()
      .nullish(),
    buyAmount: bigLike,
    minBuyAmount: bigLike,
    sellAmount: bigLike,
  })
  .loose();

const RelayStepSchema = z
  .object({
    id: z.string(),
    kind: z.string().nullish(),
    items: z
      .array(
        z
          .object({
            status: z.string().nullish(),
            data: TxSchema.nullish(),
          })
          .loose(),
      )
      .default([]),
  })
  .loose();

const RelayAmountSchema = z.object({ amount: bigLike, minimumAmount: bigLike, amountUsd: numLike }).loose().nullish();

const RelayQuoteSchema = z
  .object({
    requestId: z.string().nullish(),
    steps: z.array(RelayStepSchema).default([]),
    details: z
      .object({
        currencyIn: RelayAmountSchema,
        currencyOut: RelayAmountSchema,
        totalImpact: z.object({ percent: numLike }).loose().nullish(),
      })
      .loose()
      .nullish(),
  })
  .loose();

export const BestQuoteSchema = z
  .object({
    provider: z.string(),
    relay: RelayQuoteSchema.nullish(),
    rialto: DirectQuoteSchema.nullish(),
    zeroex: DirectQuoteSchema.nullish(),
    display: z.object({ amountOut: bigLike, minAmountOut: bigLike, totalImpactPercent: numLike }).loose().nullish(),
  })
  .loose();

export type BestQuote = z.infer<typeof BestQuoteSchema>;

export interface SwapTx {
  kind: "approve" | "swap";
  to: Address;
  data: Hex;
  value: bigint;
}

export interface SwapPlan {
  provider: SwapProvider;
  /** Relay's request id, used to confirm the fill through its status endpoint. */
  requestId: string | null;
  amountOut: bigint;
  minAmountOut: bigint;
  /** Total price impact in percent (2.2 == 2.2%), when the provider reports one. */
  priceImpactPct: number | null;
  txs: SwapTx[];
}

export class UnsupportedQuoteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedQuoteError";
  }
}

const ERC20_APPROVE_ABI = [
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

export function encodeApprove(spender: Address, amount: bigint): Hex {
  return encodeFunctionData({ abi: ERC20_APPROVE_ABI, functionName: "approve", args: [spender, amount] });
}

function big(value: string | null | undefined, what: string): bigint {
  if (value === null || value === undefined) throw new UnsupportedQuoteError(`quote has no ${what}`);
  return BigInt(value);
}

function tx(kind: SwapTx["kind"], t: z.infer<typeof TxSchema>): SwapTx {
  return { kind, to: t.to, data: t.data, value: t.value === null ? 0n : BigInt(t.value) };
}

/** Turns whichever provider won into the ordered transactions to send and the amounts they should produce. */
export function planSwap(quote: BestQuote): SwapPlan {
  const provider = quote.provider;
  const display = quote.display ?? null;

  if (provider === "relay") {
    const relay = quote.relay;
    if (!relay) throw new UnsupportedQuoteError("relay quote is missing its payload");
    const txs: SwapTx[] = [];
    for (const step of relay.steps) {
      if (step.kind && step.kind !== "transaction") {
        throw new UnsupportedQuoteError(
          `relay step "${step.id}" needs a ${step.kind}, which the hot wallet does not do`,
        );
      }
      for (const item of step.items) {
        if (item.status === "complete" || !item.data) continue;
        txs.push(tx(step.id === "approve" ? "approve" : "swap", item.data));
      }
    }
    if (!txs.some((t) => t.kind === "swap")) throw new UnsupportedQuoteError("relay quote has no swap transaction");
    const out = relay.details?.currencyOut ?? null;
    return {
      provider,
      requestId: relay.requestId ?? null,
      amountOut: big(out?.amount ?? display?.amountOut, "output amount"),
      minAmountOut: big(
        out?.minimumAmount ?? display?.minAmountOut ?? out?.amount ?? display?.amountOut,
        "minimum output",
      ),
      priceImpactPct: relay.details?.totalImpact?.percent ?? display?.totalImpactPercent ?? null,
      txs,
    };
  }

  if (provider === "rialto" || provider === "zeroex") {
    const direct = quote[provider];
    if (!direct) throw new UnsupportedQuoteError(`${provider} quote is missing its payload`);
    const txs: SwapTx[] = [];
    if (direct.approvalRequired && direct.approval) {
      txs.push({
        kind: "approve",
        to: direct.approval.token,
        data: encodeApprove(direct.approval.spender, BigInt(direct.approval.amount)),
        value: 0n,
      });
    } else if (direct.approvalRequired) {
      throw new UnsupportedQuoteError(`${provider} quote needs an approval but did not say which`);
    }
    txs.push(tx("swap", direct.tx));
    const amountOut = big(direct.buyAmount ?? display?.amountOut, "output amount");
    const minOut = direct.minBuyAmount ?? display?.minAmountOut ?? null;
    return {
      provider,
      requestId: null,
      amountOut,
      minAmountOut: minOut === null ? amountOut : BigInt(minOut),
      priceImpactPct: display?.totalImpactPercent ?? null,
      txs,
    };
  }

  throw new UnsupportedQuoteError(`unknown swap provider "${provider}"`);
}

/** The native coin as long.xyz's quote router names it. */
export const NATIVE_TOKEN: Address = zeroAddress;
