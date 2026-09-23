/** The three panels that share the screen on desktop; each one can also fill the screen on its own on mobile. */
export const QUADRANTS = ["bot", "summary", "launches"] as const;
export type Quadrant = (typeof QUADRANTS)[number];

/** What the bottom bar can show: the overview grid, one of its panels, or one of the full-screen views. */
export type View = "overview" | Quadrant | "rules" | "log" | "credits" | "history";
export const VIEWS: readonly View[] = ["overview", ...QUADRANTS, "rules", "log", "credits", "history"];

/** Keep in sync with the `@media (min-width: 1024px)` rule for `.quad` in styles.css. */
export const DESKTOP_QUERY = "(min-width: 1024px)";

export const VIEW_STORAGE_KEY = "elimeme.dashboard.view";

export function isView(value: unknown): value is View {
  return typeof value === "string" && (VIEWS as readonly string[]).includes(value);
}

export function isQuadrant(view: View): view is Quadrant {
  return (QUADRANTS as readonly string[]).includes(view);
}

/**
 * The view the bar renders for a stored choice. Desktop folds a single panel back into the overview, since it
 * shows all three; mobile has no overview, so it opens on the first panel instead. The stored choice is left alone,
 * so a phone that picked Summary gets Summary back after a spell on a wide screen.
 */
export function effectiveView(view: View, desktop: boolean): View {
  if (desktop) return isQuadrant(view) ? "overview" : view;
  return view === "overview" ? "bot" : view;
}

export function loadView(): View {
  try {
    const raw = localStorage.getItem(VIEW_STORAGE_KEY);
    if (isView(raw)) return raw;
  } catch {
    /* storage unavailable; fall through to the default */
  }
  return "overview";
}

export function saveView(view: View): void {
  try {
    localStorage.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    /* best effort */
  }
}
