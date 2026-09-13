import { SORT_KEYS, SORT_LABELS, isSortKey, type SortDirection, type SortKey } from "../lib/sort.js";
import { SortIcon } from "./Icons.js";

interface Props {
  sortKey: SortKey;
  direction: SortDirection;
  onChange: (key: SortKey, direction: SortDirection) => void;
}

/** "Sort by" picker plus a direction toggle. */
export function SortControl({ sortKey, direction, onChange }: Props) {
  const descending = direction === "desc";
  return (
    <div className="sort" role="group" aria-label="Sort tokens">
      <label className="sort__label" htmlFor="sort-key">
        Sort by
      </label>
      <select
        id="sort-key"
        className="sort__select"
        value={sortKey}
        onChange={(e) => {
          const next = e.target.value;
          if (isSortKey(next)) onChange(next, direction);
        }}
      >
        {SORT_KEYS.map((key) => (
          <option key={key} value={key}>
            {SORT_LABELS[key]}
          </option>
        ))}
      </select>
      <button
        type="button"
        className={`btn btn--ghost sort__dir ${descending ? "sort__dir--desc" : ""}`}
        onClick={() => onChange(sortKey, descending ? "asc" : "desc")}
        title={descending ? "Highest first; click for lowest first" : "Lowest first; click for highest first"}
        aria-label={descending ? "Sorted descending" : "Sorted ascending"}
        aria-pressed={descending}
      >
        <SortIcon />
        {descending ? "High to low" : "Low to high"}
      </button>
    </div>
  );
}
