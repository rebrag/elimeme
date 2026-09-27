import type { ComponentType, SVGProps } from "react";
import type { View } from "../lib/views.js";
import {
  BotIcon,
  FeedIcon,
  GridIcon,
  HistoryIcon,
  LaunchIcon,
  LogIcon,
  ReceiptIcon,
  RulesIcon,
  StatsIcon,
} from "./Icons.js";

interface Item {
  view: View;
  label: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  /** Desktop shows the four panels together, so it offers the overview instead of each one. */
  desktop: boolean;
  mobile: boolean;
}

const ITEMS: readonly Item[] = [
  { view: "overview", label: "Overview", icon: GridIcon, desktop: true, mobile: false },
  { view: "feed", label: "Feed", icon: FeedIcon, desktop: false, mobile: true },
  { view: "bot", label: "Bot", icon: BotIcon, desktop: false, mobile: true },
  { view: "summary", label: "Summary", icon: StatsIcon, desktop: false, mobile: true },
  { view: "launches", label: "Launches", icon: LaunchIcon, desktop: false, mobile: true },
  { view: "rules", label: "Rules", icon: RulesIcon, desktop: true, mobile: true },
  { view: "log", label: "Log", icon: LogIcon, desktop: true, mobile: true },
  { view: "credits", label: "Credits", icon: ReceiptIcon, desktop: true, mobile: true },
  { view: "history", label: "History", icon: HistoryIcon, desktop: true, mobile: true },
];

interface Props {
  /** The view on screen (after the desktop/mobile folding), so the right button lights up. */
  view: View;
  desktop: boolean;
  onSelect: (view: View) => void;
}

/** The bar across the bottom that picks what fills the screen. */
export function BottomNav({ view, desktop, onSelect }: Props) {
  return (
    <nav className="bottomnav" aria-label="Views">
      {ITEMS.filter((i) => (desktop ? i.desktop : i.mobile)).map(({ view: v, label, icon: Icon }) => (
        <button
          key={v}
          type="button"
          className="bottomnav__btn"
          aria-current={view === v ? "page" : undefined}
          onClick={() => onSelect(v)}
        >
          <Icon />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}
