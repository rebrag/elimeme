import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import type { LongApi, PreparedLaunch } from "../src/long/api.js";
import type { Clients } from "../src/long/chain.js";
import { fillDescription, publishLaunch, TickerReservedError, type PublishStep } from "../src/long/launch.js";

const log = pino({ level: "silent" });
const WALLET = "0xD4A2F1679EAC382f13068d2e0b47D37FFc94B13F" as Address;
const TOKEN = "0xd3913e4AcEd9a4f73cEdfB479Cefd3DB9af31E18" as Address;
const NUMERAIRE = "0x322F0929c4625eD5bAd873c95208D54E1c003b2d" as Address;
const prepared: PreparedLaunch = {
  to: "0x1111111111111111111111111111111111111111",
  data: "0x00ff",
  expectedAsset: TOKEN,
  deadline: 0,
};

function harness(opts: { reverted?: boolean; sendError?: Error } = {}) {
  const api = {
    uploadImage: vi.fn(() => Promise.resolve("imgcid")),
    uploadMetadata: vi.fn(() => Promise.resolve("metacid")),
    prepareLaunch: vi.fn(() => Promise.resolve(prepared)),
  };
  const walletClient = {
    sendTransaction: vi.fn(() => (opts.sendError ? Promise.reject(opts.sendError) : Promise.resolve("0xabc"))),
  };
  const publicClient = {
    waitForTransactionReceipt: vi.fn(() =>
      Promise.resolve({ status: opts.reverted ? "reverted" : "success", gasUsed: 100n, effectiveGasPrice: 2n }),
    ),
  };
  const clients = { account: { address: WALLET }, walletClient, publicClient } as unknown as Clients;
  const steps: PublishStep[] = [];
  const queued: string[] = [];
  const deps = {
    clients,
    api: api as unknown as LongApi,
    log,
    onStep: (s: PublishStep) => void steps.push(s),
    send: <T>(fn: () => Promise<T>) => {
      queued.push("send");
      return fn();
    },
  };
  const input = {
    name: "Pink Truck",
    ticker: "PINK",
    description: "Launched the moment @tesla tweeted. https://x.com/tesla/status/1",
    numeraire: NUMERAIRE,
    image: { bytes: new Uint8Array([1, 2]), mime: "image/png", filename: "pink.png" },
    socialLinks: [{ label: "X", url: "https://x.com/tesla/status/1" }],
    privyToken: "token",
  };
  return { api, walletClient, publicClient, deps, input, steps, queued };
}

describe("publishLaunch", () => {
  it("fills the description template", () => {
    expect(
      fillDescription("By @{handle}: {tweetUrl}", { authorHandle: "tesla", url: "https://x.com/t/status/1" }),
    ).toBe("By @tesla: https://x.com/t/status/1");
  });

  it("uploads, prepares and stops there on a dry run", async () => {
    const h = harness();
    const out = await publishLaunch(h.deps, { ...h.input, live: false });
    expect(out).toMatchObject({
      imageCid: "imgcid",
      metadataCid: "metacid",
      tokenAddress: TOKEN,
      txHash: null,
      dryRun: true,
      gasWei: null,
    });
    expect(h.api.uploadImage).toHaveBeenCalledWith(h.input.image.bytes, "pink.png", "image/png");
    expect(h.api.uploadMetadata).toHaveBeenCalledWith({
      name: "Pink Truck",
      description: h.input.description,
      feeReceiver: WALLET,
      imageHash: "ipfs://imgcid",
      socialLinks: h.input.socialLinks,
    });
    expect(h.api.prepareLaunch).toHaveBeenCalledWith(
      {
        launcher: WALLET,
        name: "Pink Truck",
        ticker: "PINK",
        numeraire: NUMERAIRE,
        tokenURI: "ipfs://metacid",
        feeReceiver: WALLET,
      },
      "token",
    );
    expect(h.walletClient.sendTransaction).not.toHaveBeenCalled();
    expect(h.steps).toEqual(["upload-image", "upload-metadata", "prepare"]);
    expect(Object.keys(out.timings)).toEqual(["upload-image", "upload-metadata", "prepare"]);
    expect(h.queued).toEqual([]);
  });

  it("sends the prepared calldata with no value through the sender and waits for the receipt", async () => {
    const h = harness();
    const out = await publishLaunch(h.deps, { ...h.input, live: true });
    expect(out).toMatchObject({ txHash: "0xabc", dryRun: false, gasWei: 200n, tokenAddress: TOKEN });
    expect(h.walletClient.sendTransaction).toHaveBeenCalledWith({
      account: { address: WALLET },
      to: prepared.to,
      data: prepared.data,
      value: 0n,
    });
    expect(h.publicClient.waitForTransactionReceipt).toHaveBeenCalledWith({
      hash: "0xabc",
      confirmations: 2,
      timeout: 120_000,
    });
    expect(h.steps).toEqual(["upload-image", "upload-metadata", "prepare", "broadcast", "confirmed"]);
    expect(h.queued).toEqual(["send"]);
  });

  it("names a ticker reserved between the check and the send, and a reverted transaction", async () => {
    const reserved = harness({ sendError: new Error("execution reverted: TickerReserved()") });
    await expect(publishLaunch(reserved.deps, { ...reserved.input, live: true })).rejects.toBeInstanceOf(
      TickerReservedError,
    );
    await expect(publishLaunch(reserved.deps, { ...reserved.input, live: true })).rejects.toThrow(
      /Ticker PINK was reserved/,
    );

    const reverted = harness({ reverted: true });
    await expect(publishLaunch(reverted.deps, { ...reverted.input, live: true })).rejects.toThrow(/0xabc reverted/);
  });
});
