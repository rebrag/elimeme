/** Display helpers. Missing values render as "-" rather than 0 so a dead price feed never looks like a loss. */

export const NA = "-";

const usdFull = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const usdCompact = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});
const numCompact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
const numFull = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
const numFine = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });

export function formatUsd(
  value: number | null | undefined,
  opts: { compact?: boolean; signed?: boolean } = {},
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NA;
  const abs = Math.abs(value);
  let text: string;
  if (abs > 0 && abs < 0.01) text = "<$0.01";
  else text = opts.compact && abs >= 10_000 ? usdCompact.format(abs) : usdFull.format(abs);
  if (value < 0) return `-${text}`;
  return opts.signed && value > 0 ? `+${text}` : text;
}

/** Small USD prices (memecoins) need more precision than cents. */
export function formatPrice(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NA;
  if (value === 0) return "$0";
  if (value >= 1) return usdFull.format(value);
  const digits = Math.min(10, Math.max(4, 2 - Math.floor(Math.log10(value))));
  return `$${value.toFixed(digits).replace(/0+$/, "")}`;
}

export function formatPct(fraction: number | null | undefined): string {
  if (fraction === null || fraction === undefined || !Number.isFinite(fraction)) return NA;
  const pct = fraction * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(Math.abs(pct) < 10 ? 2 : 1)}%`;
}

/** Raw token amount (decimal string) to a readable number with the given decimals. */
export function formatUnits(
  raw: string | null | undefined,
  decimals: number,
  opts: { compact?: boolean; fine?: boolean } = {},
): string {
  if (raw === null || raw === undefined || !/^\d+$/.test(raw)) return NA;
  const value = BigInt(raw);
  if (value === 0n) return "0";
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const frac = value % base;
  const num = Number(whole) + Number(frac) / Number(base);
  if (opts.compact && num >= 1000) return numCompact.format(num);
  if (opts.fine) return num < 0.000001 ? "<0.000001" : numFine.format(num);
  if (num < 0.0001) return "<0.0001";
  return numFull.format(num);
}

/** A whole-number count such as holders, compact from a thousand up ("56.42K"). */
export function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NA;
  return value >= 1000 ? numCompact.format(value) : String(Math.round(value));
}

/** `fine` keeps six decimals: a sale of a few dollars of holdings is a few thousandths of an ETH. */
export function formatEth(wei: string | null | undefined, opts: { fine?: boolean } = {}): string {
  const text = formatUnits(wei, 18, opts);
  return text === NA ? NA : `${text} ETH`;
}

/** USD value of a wei amount at the given ETH price, or null without a price. */
export function weiToUsd(wei: string | null | undefined, ethUsd: number | null): number | null {
  if (wei === null || wei === undefined || ethUsd === null || !/^\d+$/.test(wei)) return null;
  return (Number(BigInt(wei) / 10n ** 9n) / 1e9) * ethUsd;
}

export function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

export function timeAgo(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return NA;
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return NA;
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** "Nov 2017": the month an account was created, the way X shows it. */
export function formatMonthYear(iso: string | null | undefined): string {
  if (!iso) return NA;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", year: "numeric" });
}

/** `1a2b3c4* main [worktree]`: short commit, a star for uncommitted changes, the branch, the worktree directory. */
export function describeBuild(build: {
  shortSha: string | null;
  dirty: boolean | null;
  branch: string | null;
  worktree: string | null;
}): string {
  const parts = [`${build.shortSha ?? "unknown"}${build.dirty ? "*" : ""}`];
  if (build.branch) parts.push(build.branch);
  if (build.worktree) parts.push(`[${build.worktree}]`);
  return parts.join(" ");
}

/** A duration in ms as "12s", "3m 05s" or "2h 14m". */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, "0")}m`;
}
