import type { ReactNode } from "react";

interface Props {
  label: string;
  value: string;
  sub?: ReactNode;
  tone?: "neutral" | "up" | "down" | "accent" | undefined;
  hero?: boolean | undefined;
  title?: string | undefined;
}

/** One summary tile. `hero` makes it the largest element on the page (the number you look at first). */
export function Stat({ label, value, sub, tone = "neutral", hero = false, title }: Props) {
  return (
    <div className={`stat stat--${tone} ${hero ? "stat--hero" : ""}`} title={title}>
      <span className="stat__label">{label}</span>
      <span className="stat__value">{value}</span>
      {sub && <span className="stat__sub">{sub}</span>}
    </div>
  );
}
