/**
 * One live bot per hot wallet, machine-wide: ELIMEME_HOME/locks/wallet-<address>.lock.
 *
 * state/bot.lock already stops two bots from sharing a state directory, but two worktrees with their own state
 * directories would each launch on every tweet. This lock is taken only while a bot is effectively live, so
 * dry-run bots in scratch directories never contend, and it names its holder so a refusal can say who.
 */
import { mkdir, open, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { isAlive as pidAlive } from "./registry.js";

export interface LockOwner {
  pid: number;
  instanceId: string;
  cwd: string;
  stateDir: string;
}
export interface LockRecord extends LockOwner {
  acquiredAt: string;
}

const LockSchema: z.ZodType<LockRecord, unknown> = z.object({
  pid: z.number().int().positive(),
  instanceId: z.string(),
  cwd: z.string(),
  stateDir: z.string(),
  acquiredAt: z.string(),
});

export class WalletLockHeld extends Error {
  constructor(readonly holder: LockRecord) {
    super(
      `another live bot holds the wallet: pid ${holder.pid} from ${holder.cwd} (state ${holder.stateDir}, since ${holder.acquiredAt})`,
    );
    this.name = "WalletLockHeld";
  }
}

export interface WalletLock {
  readonly file: string;
  release(): Promise<void>;
}

export function walletLockFile(home: string, wallet: string): string {
  return join(home, "locks", `wallet-${wallet.toLowerCase()}.lock`);
}

export async function readWalletLock(home: string, wallet: string): Promise<LockRecord | null> {
  try {
    const raw: unknown = JSON.parse(await readFile(walletLockFile(home, wallet), "utf8"));
    return LockSchema.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Exclusive create; on collision the holder is read and, when its process is gone (or it is this process from an
 * earlier grant), the stale file is replaced. A living holder is reported, never evicted.
 */
export async function acquireWalletLock(
  home: string,
  wallet: string,
  owner: LockOwner,
  alive: (pid: number) => boolean = pidAlive,
): Promise<WalletLock> {
  const file = walletLockFile(home, wallet);
  await mkdir(join(home, "locks"), { recursive: true });
  const record: LockRecord = { ...owner, acquiredAt: new Date().toISOString() };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(file, "wx");
      try {
        await handle.writeFile(JSON.stringify(record, null, 2), "utf8");
      } finally {
        await handle.close();
      }
      return {
        file,
        release: async () => {
          const current = await readWalletLock(home, wallet);
          if (current && current.pid === owner.pid) await rm(file, { force: true });
        },
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const holder = await readWalletLock(home, wallet);
      if (holder && holder.pid !== owner.pid && alive(holder.pid)) throw new WalletLockHeld(holder);
      // Dead holder, our own earlier grant, or an unreadable file: clear it and try once more.
      await rm(file, { force: true });
    }
  }
  throw new Error(`could not take the wallet lock at ${file}`);
}
