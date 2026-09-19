import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DASHBOARD_PORT_DEFAULT,
  DASHBOARD_WEB_PORT_DEFAULT,
  WORKTREE_PORT_SPAN,
  loopbackOrigins,
  resolveDashboardPorts,
  worktreeName,
  worktreePortOffset,
} from "../src/config/ports.js";

const roots: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "elimeme-ports-"));
  roots.push(dir);
  return dir;
}

/** A main checkout has a `.git` directory. */
function mainCheckout(): string {
  const root = tempRoot();
  mkdirSync(join(root, ".git"));
  return root;
}

/** A linked worktree has a `.git` file pointing back at the main repository. */
function linkedWorktree(name: string): string {
  const root = join(tempRoot(), name);
  mkdirSync(root);
  writeFileSync(join(root, ".git"), `gitdir: C:/somewhere/.git/worktrees/${name}\n`);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("worktreeName", () => {
  it("is null in a main checkout", () => {
    expect(worktreeName(mainCheckout())).toBeNull();
  });

  it("is the worktree directory name in a linked worktree, also from a subdirectory", () => {
    const root = linkedWorktree("feature-x-1a2b3c");
    mkdirSync(join(root, "web", "src"), { recursive: true });
    expect(worktreeName(root)).toBe("feature-x-1a2b3c");
    expect(worktreeName(join(root, "web", "src"))).toBe("feature-x-1a2b3c");
  });

  it("is null outside any repository", () => {
    expect(worktreeName(tempRoot())).toBeNull();
  });
});

describe("worktreePortOffset", () => {
  it("is stable and within 1..WORKTREE_PORT_SPAN", () => {
    for (const name of ["a", "token-image-enlargement-22eecf", "react-trading-dashboard", "ünïcode"]) {
      const offset = worktreePortOffset(name);
      expect(offset).toBe(worktreePortOffset(name));
      expect(offset).toBeGreaterThanOrEqual(1);
      expect(offset).toBeLessThanOrEqual(WORKTREE_PORT_SPAN);
    }
  });

  it("separates typical sibling worktree names", () => {
    expect(worktreePortOffset("feature-a-111111")).not.toBe(worktreePortOffset("feature-b-222222"));
  });
});

describe("resolveDashboardPorts", () => {
  it("uses the documented defaults in the main checkout", () => {
    expect(resolveDashboardPorts({}, mainCheckout())).toEqual({
      api: DASHBOARD_PORT_DEFAULT,
      web: DASHBOARD_WEB_PORT_DEFAULT,
      worktree: null,
    });
  });

  it("shifts both ports by the same offset in a linked worktree, keeping the ranges apart", () => {
    const root = linkedWorktree("token-image-enlargement-22eecf");
    const ports = resolveDashboardPorts({}, root);
    const offset = worktreePortOffset("token-image-enlargement-22eecf");
    expect(ports).toEqual({
      api: DASHBOARD_PORT_DEFAULT + offset,
      web: DASHBOARD_WEB_PORT_DEFAULT + offset,
      worktree: "token-image-enlargement-22eecf",
    });
    expect(ports.api).not.toBe(DASHBOARD_PORT_DEFAULT);
    expect(DASHBOARD_PORT_DEFAULT + WORKTREE_PORT_SPAN).toBeLessThan(DASHBOARD_WEB_PORT_DEFAULT);
  });

  it("lets DASHBOARD_PORT and DASHBOARD_WEB_PORT override the worktree offset", () => {
    const ports = resolveDashboardPorts({ DASHBOARD_PORT: "4900", DASHBOARD_WEB_PORT: "5900" }, linkedWorktree("wt"));
    expect(ports.api).toBe(4900);
    expect(ports.web).toBe(5900);
  });

  it("gives a launcher-assigned PORT precedence over DASHBOARD_PORT", () => {
    const ports = resolveDashboardPorts({ PORT: "52466", DASHBOARD_PORT: "4900" }, mainCheckout());
    expect(ports.api).toBe(52466);
    expect(ports.web).toBe(DASHBOARD_WEB_PORT_DEFAULT);
  });

  it("treats blank values as unset", () => {
    expect(resolveDashboardPorts({ PORT: "", DASHBOARD_PORT: " " }, mainCheckout()).api).toBe(DASHBOARD_PORT_DEFAULT);
  });

  it("rejects ports that are not integers in 1..65535", () => {
    const root = mainCheckout();
    expect(() => resolveDashboardPorts({ DASHBOARD_PORT: "abc" }, root)).toThrow(/DASHBOARD_PORT/);
    expect(() => resolveDashboardPorts({ PORT: "70000" }, root)).toThrow(/PORT must be/);
    expect(() => resolveDashboardPorts({ DASHBOARD_WEB_PORT: "0" }, root)).toThrow(/DASHBOARD_WEB_PORT/);
  });
});

describe("loopbackOrigins", () => {
  it("trusts the served UI and the Vite dev server on both loopback names", () => {
    expect(loopbackOrigins({ api: 4780, web: 5173, worktree: null })).toEqual([
      "http://127.0.0.1:4780",
      "http://localhost:4780",
      "http://127.0.0.1:5173",
      "http://localhost:5173",
    ]);
  });
});
