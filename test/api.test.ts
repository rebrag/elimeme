import { describe, expect, it } from "vitest";
import { LongApi, validatePreparedLaunch } from "../src/long/api.js";
import { LAUNCH_FACTORY_ADDRESS } from "../src/long/constants.js";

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
