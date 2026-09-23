import { useState } from "react";
import type { SpendDay } from "../../../src/dashboard/types.js";
import { dayLabel, formatCredits, GROUPS, groupTotals, niceMax } from "../lib/spend.js";

/** Daily API credits for the last 30 days, stacked by what they paid for; hover or focus a day for its numbers. */
export function SpendChart({ days }: { days: SpendDay[] }) {
  const [active, setActive] = useState<number | null>(null);
  const top = niceMax(Math.max(...days.map((d) => d.usd)));
  const shown = active === null ? null : days[active];
  const totals = shown ? groupTotals(shown) : null;
  const last = days.length - 1;

  return (
    <figure className="spendchart">
      <figcaption className="spendchart__legend">
        {GROUPS.map((g) => (
          <span key={g.key} className="spendchart__key">
            <span className="spendchart__swatch" style={{ background: g.color }} />
            {g.label}
          </span>
        ))}
      </figcaption>
      <div className="spendchart__frame">
        <div className="spendchart__yaxis" aria-hidden="true">
          <span>{formatCredits(top)}</span>
          <span>{formatCredits(top / 2)}</span>
          <span>$0</span>
        </div>
        <div className="spendchart__plot" onMouseLeave={() => setActive(null)}>
          <div className="spendchart__grid" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <div className="spendchart__bars">
            {days.map((d, i) => {
              const t = groupTotals(d);
              return (
                <button
                  key={d.date}
                  type="button"
                  className={`spendchart__day${active === i ? " spendchart__day--on" : ""}`}
                  aria-label={`${dayLabel(d.date)}: ${formatCredits(d.usd)}`}
                  onMouseEnter={() => setActive(i)}
                  onFocus={() => setActive(i)}
                  onBlur={() => setActive(null)}
                >
                  {d.usd > 0 && (
                    <span className="spendchart__stack" style={{ height: `${(100 * d.usd) / top}%` }}>
                      {GROUPS.map((g) =>
                        t[g.key] > 0 ? <span key={g.key} style={{ flexGrow: t[g.key], background: g.color }} /> : null,
                      )}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {shown && totals && active !== null && (
            <div
              className={`spendchart__tip${active > last / 2 ? " spendchart__tip--left" : ""}`}
              style={{ left: `${((active + 0.5) / days.length) * 100}%` }}
              role="status"
            >
              <strong>{dayLabel(shown.date)}</strong>
              <span className="spendchart__tiptotal">{formatCredits(shown.usd)}</span>
              {GROUPS.map((g) => (
                <span key={g.key} className="spendchart__tiprow">
                  <span className="spendchart__swatch" style={{ background: g.color }} />
                  {g.label}
                  <span className="mono">{formatCredits(totals[g.key])}</span>
                </span>
              ))}
            </div>
          )}
        </div>
        <span aria-hidden="true" />
        <div className="spendchart__xaxis" aria-hidden="true">
          <span>{days[0] ? dayLabel(days[0].date) : ""}</span>
          <span>{days[Math.floor(last / 2)] ? dayLabel(days[Math.floor(last / 2)]!.date) : ""}</span>
          <span>today</span>
        </div>
      </div>
    </figure>
  );
}
