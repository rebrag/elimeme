import { describe, expect, it } from "vitest";
import { LongApi, validatePreparedLaunch } from "../src/long/api.js";
import { LAUNCH_FACTORY_ADDRESS } from "../src/long/constants.js";
import { Pacer } from "../src/long/pacer.js";

/** A pacer on a fake clock that never really waits, so a test sees the holds it would have imposed. */
function instantPacer() {
  const sleeps: number[] = [];
  let now = 1_000_000;
  const pacer = new Pacer({
    ratePerSec: 1000,
    burst: 1000,
    cooldownMs: 100,
    now: () => now,
    sleep: (ms) => {
      sleeps.push(ms);
      now += ms;
      return Promise.resolve();
    },
  });
  return { pacer, sleeps };
}

const good = {
  chainId: 4663,
  to: LAUNCH_FACTORY_ADDRESS,
  value: "0",
  data: "0x12345678abcdef",
  expectedAsset: "0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18",
  deadline: 2_000_000_000,
};

describe("validatePreparedLaunch", () => {
  it("accepts a well-formed response", () => {
    const p = validatePreparedLaunch(good, LAUNCH_FACTORY_ADDRESS, 1_900_000_000);
    expect(p.expectedAsset).toBe("0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18");
  });
  it("rejects wrong chain, wrong target, value, calldata, and expired deadline", () => {
    expect(() => validatePreparedLaunch({ ...good, chainId: 8453 }, LAUNCH_FACTORY_ADDRESS, 1)).toThrow(/chain/);
    expect(() => validatePreparedLaunch({ ...good, to: good.expectedAsset }, LAUNCH_FACTORY_ADDRESS, 1)).toThrow(
      /unexpected contract/,
    );
    expect(() => validatePreparedLaunch({ ...good, value: "1" }, LAUNCH_FACTORY_ADDRESS, 1)).toThrow(/non-zero/);
    expect(() => validatePreparedLaunch({ ...good, data: "0x1234" }, LAUNCH_FACTORY_ADDRESS, 1)).toThrow(/calldata/);
    expect(() => validatePreparedLaunch(good, LAUNCH_FACTORY_ADDRESS, 2_100_000_000)).toThrow(/deadline/);
  });
});

describe("LongApi", () => {
  it("sends the metadata body in the shape the app uses", async () => {
    let captured: { url: string; init: RequestInit } | undefined;
    const fakeFetch: typeof fetch = (url, init) => {
      const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      captured = { url: href, init: init ?? {} };
      return Promise.resolve(new Response(JSON.stringify({ result: "bafy123" }), { status: 200 }));
    };
    const api = new LongApi(fakeFetch);
    const cid = await api.uploadMetadata({
      name: "Pink Truck",
      description: "desc",
      feeReceiver: "0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18",
      imageHash: "ipfs://img",
    });
    expect(cid).toBe("bafy123");
    expect(captured?.url).toBe("https://api.long.xyz/v1/ipfs/upload-metadata");
    const body = JSON.parse(captured?.init.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({
      name: "Pink Truck",
      image_hash: "ipfs://img",
      fee_receiver: "0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18",
      categories: [],
    });
    expect(body["vesting_recipients"]).toEqual([{ address: "0x0000000000000000000000000000000000000000", amount: 0 }]);
  });
  it("shapes every request like the web app's own calls so Cloudflare lets it through", async () => {
    let headers: Record<string, string> | undefined;
    const fakeFetch: typeof fetch = (_url, init) => {
      headers = init?.headers as Record<string, string>;
      return Promise.resolve(new Response(JSON.stringify({ result: { id: 1 } }), { status: 200 }));
    };
    const api = new LongApi(fakeFetch);
    await api.getAsset("0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18");
    expect(headers).toMatchObject({
      "x-api-key": expect.stringMatching(/^lxyz_/) as string,
      "User-Agent": expect.stringContaining("Chrome/") as string,
      Origin: "https://app.long.xyz",
      Referer: "https://app.long.xyz/",
      "Sec-Fetch-Dest": "empty",
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Site": "same-site",
    });
  });
  it("holds the process after a Cloudflare challenge, sends once more, and names it when it persists", async () => {
    const challenge = () =>
      new Response("<!DOCTYPE html><title>Just a moment...</title>", {
        status: 403,
        headers: { "cf-mitigated": "challenge", "content-type": "text/html" },
      });
    let calls = 0;
    const clears: typeof fetch = () => {
      calls++;
      return Promise.resolve(
        calls < 2 ? challenge() : new Response(JSON.stringify({ result: { id: 1 } }), { status: 200 }),
      );
    };
    const cleared = instantPacer();
    const api = new LongApi(clears, undefined, undefined, cleared.pacer);
    expect(await api.getAsset("0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18")).toEqual({
      status: 200,
      indexed: true,
      challenged: false,
    });
    expect(calls).toBe(2);
    // The hold was waited out before the second send, and the pacer remembers the episode.
    expect(cleared.sleeps).toContain(100);
    expect(api.pacing.challenges).toBe(1);

    let stuck = 0;
    const never: typeof fetch = () => {
      stuck++;
      return Promise.resolve(challenge());
    };
    const held = instantPacer();
    const blocked = new LongApi(never, undefined, undefined, held.pacer);
    expect(await blocked.getAsset("0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18")).toMatchObject({
      status: 403,
      challenged: true,
    });
    // Two sends, two challenges counted; the second came after the hold, so it climbs the ladder.
    expect(stuck).toBe(2);
    expect(blocked.pacing).toMatchObject({ challenges: 2, rung: 1 });
    await expect(
      blocked.getBuilderFees(
        "0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18",
        "0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18",
      ),
    ).rejects.toThrow(/rate limit hit \(Cloudflare challenge/);
    // A plain 403 from the API itself is not a challenge and is not retried.
    let plain = 0;
    const forbidden: typeof fetch = () => {
      plain++;
      return Promise.resolve(new Response(JSON.stringify({ message: "Forbidden resource" }), { status: 403 }));
    };
    await expect(
      new LongApi(forbidden, undefined, undefined, instantPacer().pacer).getAssetDetails(
        "0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18",
      ),
    ).rejects.toThrow(/Forbidden resource/);
    expect(plain).toBe(1);
  });

  it("paces every request through the shared bucket, with the deadline starting when it is sent", async () => {
    const sent: number[] = [];
    let now = 0;
    const pacer = new Pacer({
      ratePerSec: 2,
      burst: 1,
      now: () => now,
      sleep: (ms) => {
        now += ms;
        return Promise.resolve();
      },
    });
    const fakeFetch: typeof fetch = (_url, init) => {
      sent.push(now);
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return Promise.resolve(new Response(JSON.stringify({ result: { id: 1 } }), { status: 200 }));
    };
    const api = new LongApi(fakeFetch, undefined, undefined, pacer);
    const token = "0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18";
    for (let i = 0; i < 3; i++) await api.getAsset(token);
    expect(sent).toEqual([0, 500, 1000]);
  });
  it("surfaces backend error messages", async () => {
    const fakeFetch: typeof fetch = () =>
      Promise.resolve(new Response(JSON.stringify({ message: ["ticker is reserved"] }), { status: 400 }));
    const api = new LongApi(fakeFetch);
    await expect(
      api.prepareLaunch(
        {
          launcher: "0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18",
          name: "x",
          ticker: "X",
          numeraire: "0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18",
          tokenURI: "ipfs://m",
          feeReceiver: "0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18",
        },
        "tok",
      ),
    ).rejects.toThrow(/ticker is reserved/);
  });
});
