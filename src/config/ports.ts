/**
 * Dashboard port selection that stays collision-free across git worktrees.
 *
 * The main checkout keeps the documented defaults (API 4780, Vite 5173). A linked worktree (one whose `.git` is a
 * `gitdir:` file) gets a deterministic offset derived from its directory name, so a dashboard started from a
 * worktree never fights the one running from the main checkout, and the same worktree always lands on the same port.
 *
 * Precedence, highest first:
 *   PORT                 the port a launcher assigned (the Claude Code preview sets it when it has to pick another one)
 *   DASHBOARD_PORT       explicit choice from .env or the shell
 *   worktree offset      derived, see above
 *   default              4780
 * The Vite dev port follows the same scheme with DASHBOARD_WEB_PORT and 5173.
 *
 * This module deliberately reads only plain strings and touches no dotenv, so `web/vite.config.ts` can share it.
 */
import { statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export const DASHBOARD_PORT_DEFAULT = 4780;
export const DASHBOARD_WEB_PORT_DEFAULT = 5173;
/** Worktree offsets are 1..WORKTREE_PORT_SPAN, so API ports stay below the Vite range. */
export const WORKTREE_PORT_SPAN = 199;

export interface DashboardPorts {
  /** Port the API server binds and serves the built UI from. */
  api: number;
  /** Port the Vite dev server (`npm run dashboard:web`) binds. */
  web: number;
  /** Directory name of the linked worktree the process runs in, or null in the main checkout. */
  worktree: string | null;
}

type EnvStrings = Record<string, string | undefined>;

/**
 * Name of the linked git worktree containing `cwd`, or null in the main checkout (or outside any repository).
 * A linked worktree's `.git` is a file that points at the main repository, where a main checkout has a directory.
 */
export function worktreeName(cwd: string = process.cwd()): string | null {
  let dir = cwd;
  for (;;) {
    const gitPath = join(dir, ".git");
    try {
      const stat = statSync(gitPath);
      return stat.isFile() ? basename(dir) : null;
    } catch {
      /* no .git here; keep walking up */
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Stable 1..WORKTREE_PORT_SPAN offset for a worktree name (FNV-1a), so a worktree keeps its port across restarts. */
export function worktreePortOffset(name: string): number {
  let hash = 0x811c9dc5;
  for (const ch of name) {
    hash ^= ch.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return 1 + (hash % WORKTREE_PORT_SPAN);
}

function parsePort(name: string, value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be an integer between 1 and 65535, got ${JSON.stringify(value)}`);
  }
  return port;
}

export function resolveDashboardPorts(env: EnvStrings = process.env, cwd: string = process.cwd()): DashboardPorts {
  const worktree = worktreeName(cwd);
  const offset = worktree ? worktreePortOffset(worktree) : 0;
  return {
    api:
      parsePort("PORT", env["PORT"]) ??
      parsePort("DASHBOARD_PORT", env["DASHBOARD_PORT"]) ??
      DASHBOARD_PORT_DEFAULT + offset,
    web: parsePort("DASHBOARD_WEB_PORT", env["DASHBOARD_WEB_PORT"]) ?? DASHBOARD_WEB_PORT_DEFAULT + offset,
    worktree,
  };
}

/** Browser origins the API trusts for a set of ports: the served UI plus the Vite dev server, on both loopback names. */
export function loopbackOrigins(ports: DashboardPorts): string[] {
  return [ports.api, ports.web].flatMap((port) => [`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
}
