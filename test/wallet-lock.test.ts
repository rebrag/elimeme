import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireWalletLock, readWalletLock, WalletLockHeld, walletLockFile } from "../src/runtime/wallet-lock.js";

const WALLET = "0xD4A2F1679EAC382f13068d2e0b47D37FFc94B13F";
const me = { pid: 10, instanceId: "a", cwd: "C:/a", stateDir: "C:/a/state" };
const other = { pid: 20, instanceId: "b", cwd: "C:/b", stateDir: "C:/b/state" };

describe("wallet lock", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "elimeme-lock-"));
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  it("takes the lock, names its holder, and releases it", async () => {
    const lock = await acquireWalletLock(home, WALLET, me, () => true);
    expect(lock.file).toBe(walletLockFile(home, WALLET));
    expect(await readWalletLock(home, WALLET)).toMatchObject({ pid: 10, cwd: "C:/a" });
    await lock.release();
    expect(await readWalletLock(home, WALLET)).toBeNull();
  });

  it("refuses a second live bot while the holder is alive", async () => {
    await acquireWalletLock(home, WALLET, me, () => true);
    await expect(acquireWalletLock(home, WALLET.toLowerCase(), other, () => true)).rejects.toBeInstanceOf(
      WalletLockHeld,
    );
    try {
      await acquireWalletLock(home, WALLET, other, () => true);
    } catch (err) {
      expect((err as WalletLockHeld).holder.pid).toBe(10);
      expect((err as Error).message).toContain("C:/a");
    }
  });

  it("reclaims a lock whose holder is gone, or its own earlier grant", async () => {
    await acquireWalletLock(home, WALLET, other, () => true);
    const lock = await acquireWalletLock(home, WALLET, me, (pid) => pid !== 20);
    expect(await readWalletLock(home, WALLET)).toMatchObject({ pid: 10 });
    await acquireWalletLock(home, WALLET, me, () => true);
    await lock.release();
  });

  it("replaces an unreadable lock file and never releases someone else's", async () => {
    await writeFile(walletLockFile(home, WALLET).replace(/wallet-.*$/, "x"), "", "utf8").catch(() => undefined);
    await acquireWalletLock(home, WALLET, me, () => true);
    await writeFile(walletLockFile(home, WALLET), "garbage", "utf8");
    const lock = await acquireWalletLock(home, WALLET, me, () => true);
    await writeFile(walletLockFile(home, WALLET), JSON.stringify({ ...other, acquiredAt: "x" }), "utf8");
    await lock.release();
    expect(JSON.parse(await readFile(walletLockFile(home, WALLET), "utf8"))).toMatchObject({ pid: 20 });
  });
});
