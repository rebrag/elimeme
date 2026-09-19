import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client.js";
import { RefreshIcon } from "./Icons.js";

const LEVELS: Record<number, string> = { 10: "trace", 20: "debug", 30: "info", 40: "warn", 50: "error", 60: "fatal" };
const HIDDEN = new Set(["level", "time", "pid", "hostname", "msg"]);

interface Line {
  level: string;
  time: string;
  msg: string;
  rest: string;
}

/** A pino JSON line as `time level msg {details}`; anything else is shown as it is. */
function parseLine(raw: string): Line {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (typeof obj !== "object" || obj === null || typeof obj["msg"] !== "string") throw new Error("not pino");
    const rest: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) if (!HIDDEN.has(k)) rest[k] = v;
    const time = typeof obj["time"] === "number" ? new Date(obj["time"]).toLocaleTimeString() : "";
    const level = obj["level"];
    return {
      level: typeof level === "number" ? (LEVELS[level] ?? String(level)) : typeof level === "string" ? level : "",
      time,
      msg: obj["msg"],
      rest: Object.keys(rest).length ? JSON.stringify(rest) : "",
    };
  } catch {
    return { level: "", time: "", msg: raw, rest: "" };
  }
}

interface Props {
  pid: number | null;
  /** The block is open; the tail is only fetched while it is. */
  open: boolean;
}

export function LogTail({ pid, open }: Props) {
  const [log, setLog] = useState<{ file: string; lines: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const pre = useRef<HTMLPreElement>(null);

  const load = useCallback(
    () =>
      api
        .botLog(pid, 300)
        .then((next) => {
          setLog(next);
          setError(null);
        })
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err))),
    [pid],
  );

  useEffect(() => {
    if (!open) return;
    void load();
    if (!follow) return;
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [open, follow, load]);

  useEffect(() => {
    if (follow && pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [log, follow]);

  return (
    <div className="logtail">
      <div className="logtail__bar">
        <span className="muted mono logtail__file" title={log?.file}>
          {log?.file ?? "bot.log"}
        </span>
        <label className="check">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> follow
        </label>
        <button className="btn btn--ghost btn--sm" type="button" onClick={() => void load()}>
          <RefreshIcon /> Refresh
        </button>
      </div>
      {error ? (
        <p className="muted">{error}</p>
      ) : (
        <pre className="log" ref={pre}>
          {(log?.lines ?? []).map((raw, i) => {
            const l = parseLine(raw);
            return (
              <span key={i} className={`log__line log__line--${l.level || "plain"}`}>
                {l.time && <span className="log__time">{l.time} </span>}
                {l.level && <span className="log__level">{l.level.padEnd(5)} </span>}
                <span className="log__msg">{l.msg}</span>
                {l.rest && <span className="log__rest"> {l.rest}</span>}
                {"\n"}
              </span>
            );
          })}
        </pre>
      )}
    </div>
  );
}
