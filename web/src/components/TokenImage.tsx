import { useState } from "react";

interface Props {
  src: string;
  /** Tried in order when the previous one fails to load. */
  fallbacks?: string[] | undefined;
  ticker: string;
  size?: number | undefined;
}

/** Token logo with graceful fallback: the long.xyz image, then any alternates, then a ticker monogram. */
export function TokenImage({ src, fallbacks = [], ticker, size = 56 }: Props) {
  const sources = [src, ...fallbacks.filter((f) => f !== src)];
  const [index, setIndex] = useState(0);
  const [lastSrc, setLastSrc] = useState(src);
  if (src !== lastSrc) {
    // The token behind this component changed: start the fallback chain over.
    setLastSrc(src);
    setIndex(0);
  }
  const current = sources[index];
  const style = { width: size, height: size };
  if (!current) {
    return (
      <div className="token-image token-image--mono" style={style} aria-label={ticker}>
        {ticker.slice(0, 3)}
      </div>
    );
  }
  return (
    <img
      className="token-image"
      style={style}
      src={current}
      alt={`${ticker} logo`}
      loading="lazy"
      onError={() => setIndex((i) => i + 1)}
    />
  );
}
