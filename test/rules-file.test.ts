import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accountDir, ensureRulesFile, resolveRulesFile, RULES_TEMPLATE } from "../src/config/rules-file.js";

const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const ADDRESS = privateKeyToAccount(KEY).address;

describe("where a wallet's rules live", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "elimeme-account-"));
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  it("keys the file by the hot wallet's address, lower-cased, under the home", () => {
    const file = resolveRulesFile({ ELIMEME_HOME: home, HOT_WALLET_PRIVATE_KEY: KEY });
    expect(file).toBe(resolve(home, "accounts", ADDRESS.toLowerCase(), "rules.yaml"));
    expect(accountDir(home, ADDRESS)).toBe(join(home, "accounts", ADDRESS.toLowerCase()));
  });

  it("lets RULES_FILE override it, as an absolute path", () => {
    const file = resolveRulesFile({
      RULES_FILE: "scratch/rules.yaml",
      ELIMEME_HOME: home,
      HOT_WALLET_PRIVATE_KEY: KEY,
    });
    expect(file).toBe(resolve("scratch/rules.yaml"));
  });

  it("seeds a new account from the legacy checkout file when there is one, else from the template", async () => {
    const legacy = join(home, "legacy.yaml");
    await writeFile(legacy, "rules: [legacy]\n", "utf8");
    const first = join(accountDir(home, ADDRESS), "rules.yaml");
    expect(await ensureRulesFile(first, { legacy })).toBe("legacy");
    expect(await readFile(first, "utf8")).toBe("rules: [legacy]\n");

    const other = join(accountDir(home, "0xB"), "rules.yaml");
    expect(await ensureRulesFile(other, { legacy: join(home, "missing.yaml") })).toBe("template");
    expect(await readFile(other, "utf8")).toBe(await readFile(RULES_TEMPLATE, "utf8"));
  });

  it("never touches a file that is already there", async () => {
    const file = join(accountDir(home, ADDRESS), "rules.yaml");
    await ensureRulesFile(file, { legacy: join(home, "missing.yaml") });
    await writeFile(file, "rules: [mine]\n", "utf8");
    const legacy = join(home, "legacy.yaml");
    await writeFile(legacy, "rules: [legacy]\n", "utf8");
    expect(await ensureRulesFile(file, { legacy })).toBe("existing");
    expect(await readFile(file, "utf8")).toBe("rules: [mine]\n");
  });

  it("leaves exactly one file when a bot and a dashboard seed at the same moment", async () => {
    const file = join(accountDir(home, ADDRESS), "rules.yaml");
    const seeds = await Promise.all(
      Array.from({ length: 5 }, () => ensureRulesFile(file, { legacy: join(home, "missing.yaml") })),
    );
    expect(seeds.filter((s) => s === "template")).toHaveLength(1);
    expect(seeds.filter((s) => s === "existing")).toHaveLength(4);
    expect(await readdir(accountDir(home, ADDRESS))).toEqual(["rules.yaml"]);
  });

  it("fails loudly when there is nothing to seed from", async () => {
    const file = join(accountDir(home, ADDRESS), "rules.yaml");
    await expect(
      ensureRulesFile(file, { legacy: join(home, "a.yaml"), template: join(home, "b.yaml") }),
    ).rejects.toThrow(/nothing|neither/);
  });
});
