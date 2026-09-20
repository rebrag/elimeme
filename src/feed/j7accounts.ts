/**
 * j7tracker's account list, and keeping it in step with the rules.
 *
 * The feed socket delivers posts from three kinds of account, and nothing else:
 *   main       the accounts j7tracker tracks for everyone (about 1,500 of them, mostly news outlets)
 *   custom     the accounts this login tracks privately; each one takes a slot, and slots are earned with
 *              deploys made through j7tracker or bought
 *   available  accounts other logins track privately; anyone may add them to their own feed for free
 *
 * A rule for an account outside those three never fires. This module asks the web app's HTTP API (the same one
 * the j7tracker site uses, with the session token the socket already has) which accounts the feed carries, adds
 * every handle the rules name that it can, and reports the ones it cannot with the server's reason.
 */
import { z } from "zod";

export const J7_API_URL_DEFAULT = "https://core.j7tracker.io";

/** Handles the way j7tracker keys them: no @, no whitespace, lower case. */
export function normalizeHandle(handle: string): string {
  return handle.replace(/[@\s]+/g, "").toLowerCase();
}

const WatchedSchema = z
  .object({
    x: z
      .object({ accounts: z.array(z.object({ handle: z.string() }).loose()).default([]) })
      .loose()
      .default({ accounts: [] }),
    custom: z
      .object({
        accounts: z.array(z.string()).default([]),
        availableAccounts: z.array(z.string()).default([]),
        maxAccounts: z.number().default(0),
        deployCount: z.number().default(0),
      })
      .loose()
      .default({ accounts: [], availableAccounts: [], maxAccounts: 0, deployCount: 0 }),
    available: z
      .object({ accounts: z.array(z.string()).default([]) })
      .loose()
      .default({ accounts: [] }),
  })
  .loose();

/** The server's answer to a change; `ok: false` carries the reason in `error`. */
const ReplySchema = z
  .object({ ok: z.boolean().optional(), error: z.string().optional(), code: z.string().optional() })
  .loose();

export interface J7Watched {
  /** Accounts on everyone's feed. */
  main: ReadonlySet<string>;
  /** This login's private accounts. */
  custom: ReadonlySet<string>;
  /** Available accounts this login has added. */
  added: ReadonlySet<string>;
  /** Accounts other logins track privately, open for anyone to add. */
  pool: ReadonlySet<string>;
  /** Private slots: how many this login has, and how many are in use. */
  slots: { max: number; used: number; deployCount: number };
}

/** Whether the feed delivers this handle. */
export function isTracked(watched: J7Watched, handle: string): boolean {
  const h = normalizeHandle(handle);
  return watched.main.has(h) || watched.custom.has(h) || watched.added.has(h);
}

export interface J7AccountsOptions {
  jwt: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export class J7ApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "J7ApiError";
  }
}

/** The account endpoints of j7tracker's web API, authenticated with the session token. */
export class J7Accounts {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly opts: J7AccountsOptions) {
    this.baseUrl = (opts.baseUrl ?? J7_API_URL_DEFAULT).replace(/\/$/, "");
    this.fetchImpl = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
  }

  private async call(path: string, init: { method?: string; body?: unknown } = {}): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: init.method ?? "GET",
        headers: {
          "x-session-id": this.opts.jwt,
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: controller.signal,
      });
      const json: unknown = await res.json().catch(() => ({}));
      const reply = ReplySchema.safeParse(json);
      const okBody = reply.success ? reply.data.ok !== false : true;
      if (!res.ok || !okBody) {
        const detail = reply.success ? reply.data : { error: undefined, code: undefined };
        const code = detail.code ?? (res.status === 401 ? "unauthorized" : res.status === 429 ? "rate_limited" : null);
        throw new J7ApiError(detail.error ?? `HTTP ${res.status}`, res.status, code);
      }
      return json;
    } catch (err) {
      if (err instanceof J7ApiError) throw err;
      const aborted = err instanceof Error && err.name === "AbortError";
      throw new J7ApiError(aborted ? "request timed out" : (err as Error).message, null, aborted ? "timeout" : null);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Everything the feed carries for this login, and the pool it may draw on. */
  async watched(): Promise<J7Watched> {
    const parsed = WatchedSchema.safeParse(await this.call("/api/watched-accounts"));
    if (!parsed.success) throw new J7ApiError("unexpected watched-accounts response", null, "bad_response");
    const d = parsed.data;
    const set = (list: readonly string[]) => new Set(list.map(normalizeHandle));
    return {
      main: set(d.x.accounts.map((a) => a.handle)),
      custom: set(d.custom.accounts),
      added: set(d.custom.availableAccounts),
      pool: set(d.available.accounts),
      slots: { max: d.custom.maxAccounts, used: d.custom.accounts.length, deployCount: d.custom.deployCount },
    };
  }

  /** Adds accounts from the available pool to this login's feed. */
  async addAvailable(handles: readonly string[]): Promise<void> {
    if (handles.length === 0) return;
    await this.call("/api/accounts/available", { method: "POST", body: { handles: handles.map(normalizeHandle) } });
  }

  /** Takes a private slot for an account j7tracker does not carry yet; the server refuses when there is none. */
  async addCustom(handle: string): Promise<void> {
    await this.call("/api/accounts", { method: "POST", body: { handle: normalizeHandle(handle) } });
  }
}

/** One handle the rules need that the feed does not deliver, with the server's reason. */
export interface UntrackedHandle {
  handle: string;
  reason: string;
}

export interface TrackingResult {
  checkedAt: string;
  /** Handles the rules name that the feed now delivers. */
  tracked: string[];
  /** Handles added to this login's feed during this pass, so a log can say what changed. */
  added: string[];
  untracked: UntrackedHandle[];
  slots: J7Watched["slots"];
}

/**
 * Makes sure the feed delivers every handle the rules name, adding what it can: first from the pool, which is
 * free, then into a private slot, which the server may refuse. The result is read back from the server afterwards,
 * so it reports what the feed carries rather than what the adds claimed.
 */
export async function ensureTracked(
  api: Pick<J7Accounts, "watched" | "addAvailable" | "addCustom">,
  handles: readonly string[],
  now: () => Date = () => new Date(),
): Promise<TrackingResult> {
  const wanted = [...new Set(handles.map(normalizeHandle).filter((h) => h !== ""))].sort();
  let watched = await api.watched();
  const missing = wanted.filter((h) => !isTracked(watched, h));
  const refused = new Map<string, string>();

  if (missing.length > 0) {
    const fromPool = missing.filter((h) => watched.pool.has(h));
    try {
      await api.addAvailable(fromPool);
    } catch (err) {
      for (const h of fromPool) refused.set(h, (err as Error).message);
    }
    for (const h of missing.filter((h) => !watched.pool.has(h))) {
      try {
        await api.addCustom(h);
      } catch (err) {
        refused.set(h, (err as Error).message);
      }
    }
    watched = await api.watched();
  }

  const tracked = wanted.filter((h) => isTracked(watched, h));
  const trackedSet = new Set(tracked);
  return {
    checkedAt: now().toISOString(),
    tracked,
    added: missing.filter((h) => trackedSet.has(h)),
    untracked: wanted
      .filter((h) => !trackedSet.has(h))
      .map((h) => ({ handle: h, reason: refused.get(h) ?? "j7tracker did not add the account and gave no reason" })),
    slots: watched.slots,
  };
}
