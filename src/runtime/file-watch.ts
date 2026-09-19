/**
 * Change detection for the files the bot hot-reloads (settings.json, rules.yaml, its control file).
 * It polls `stat` instead of using fs.watch: the writers replace files by rename, which fs.watch reports
 * inconsistently across platforms, and a one-second poll of three files costs nothing.
 */
import { stat } from "node:fs/promises";

export interface FileStamp {
  mtimeMs: number;
  size: number;
}

/** Called with the new stamp, or null when the file disappeared. */
export type FileChange = (stamp: FileStamp | null) => void | Promise<void>;

export interface FileWatch {
  /** Compares the file with the last stamp and runs the callback on a difference; returns whether it fired. */
  check(): Promise<boolean>;
  stop(): void;
  /** The last stamp seen; undefined before the first check when no baseline was given. */
  readonly last: FileStamp | null | undefined;
}

export interface WatchOptions {
  intervalMs?: number;
  /** The stamp the caller already loaded, so the first check does not fire for the file as it was at startup. */
  baseline?: FileStamp | null;
  onError?: (err: Error) => void;
}

export async function stampFile(path: string): Promise<FileStamp | null> {
  try {
    const s = await stat(path);
    return { mtimeMs: s.mtimeMs, size: s.size };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

function same(a: FileStamp | null, b: FileStamp | null): boolean {
  if (a === null || b === null) return a === b;
  return a.mtimeMs === b.mtimeMs && a.size === b.size;
}

export function watchFile(path: string, onChange: FileChange, opts: WatchOptions = {}): FileWatch {
  let last: FileStamp | null | undefined = opts.baseline;
  let busy = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const check = async (): Promise<boolean> => {
    if (busy) return false;
    busy = true;
    try {
      const now = await stampFile(path);
      if (last === undefined) {
        last = now;
        return false;
      }
      if (same(now, last)) return false;
      last = now;
      await onChange(now);
      return true;
    } catch (err) {
      opts.onError?.(err as Error);
      return false;
    } finally {
      busy = false;
    }
  };

  if (opts.intervalMs !== 0) {
    timer = setInterval(() => void check(), opts.intervalMs ?? 1000);
    timer.unref();
  }

  return {
    check,
    stop: () => {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
    get last() {
      return last;
    },
  };
}
