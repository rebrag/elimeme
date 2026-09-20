export type LaunchView = "launched" | "refused";

const STORAGE_KEY = "elimeme.dashboard.launchView";

export function loadLaunchView(): LaunchView {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === "launched" || raw === "refused") return raw;
  } catch {
    /* storage unavailable; start on the launches */
  }
  return "launched";
}

export function saveLaunchView(view: LaunchView): void {
  try {
    localStorage.setItem(STORAGE_KEY, view);
  } catch {
    /* best effort */
  }
}

interface Props {
  view: LaunchView;
  counts: { launched: number; refused: number };
  onChange: (view: LaunchView) => void;
}

const OPTIONS: { value: LaunchView; label: string; hint: string }[] = [
  { value: "launched", label: "Launched", hint: "Coins that exist on chain" },
  {
    value: "refused",
    label: "Not funny enough",
    hint: "Ideas the judge scored below the bar: nothing was made, only the naming call was spent",
  },
];

/** Switches the Launches panel between the coins that launched and the ideas the judge refused. */
export function LaunchViewToggle({ view, counts, onChange }: Props) {
  return (
    <div className="segmented segmented--sm" role="radiogroup" aria-label="Launches view">
      {OPTIONS.map((o) => (
        <label
          key={o.value}
          className={`segmented__option ${view === o.value ? "segmented__option--on" : ""}`}
          title={o.hint}
        >
          <input
            type="radio"
            name="launch-view"
            value={o.value}
            checked={view === o.value}
            onChange={() => onChange(o.value)}
          />
          {o.label}
          <span className="segmented__count">{counts[o.value]}</span>
        </label>
      ))}
    </div>
  );
}
