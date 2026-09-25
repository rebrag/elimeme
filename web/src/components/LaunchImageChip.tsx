import type { LaunchImage, LaunchImageMode, PictureSource } from "../../../src/dashboard/types.js";
import { formatCount, formatUsd } from "../lib/format.js";
import { HoverCard } from "./HoverCard.js";
import { ImageIcon } from "./Icons.js";

/** Short chip text for where the picture came from. */
const CHIP: Record<PictureSource, string> = {
  reused: "Reused logo",
  generated: "Generated",
  remixed: "Remixed",
  tweet: "Tweet pic",
  cached: "Keyword pic",
  fallback: "Fallback pic",
};

/** The same, spelled out for the card heading. */
const SOURCE: Record<PictureSource, string> = {
  reused: "Reused logo",
  generated: "Generated picture",
  remixed: "Remixed tweet picture",
  tweet: "The tweet's picture",
  cached: "Keyword picture",
  fallback: "Rule's fallback picture",
};

/** What each image mode sets out to do, before any fallback. */
const MODE: Record<LaunchImageMode, string> = {
  reuse: "copy an existing coin's logo from gmgn.ai",
  generate: "draw a new picture",
  cached: "keyword picture, or the tweet's animal photo",
  tweet: "the tweet's own picture",
};

interface Props {
  image: LaunchImage;
  /** The borrowed coin's gmgn.ai page; the chip links there when set. */
  href: string | null;
}

/**
 * Where a launch's picture came from, as a footer chip; hover or focus it for the gmgn.ai search and the borrowed
 * coin. On a reuse launch whose coin is on record it also links to that coin on gmgn.ai.
 */
export function LaunchImageChip({ image, href }: Props) {
  // A reuse launch whose search came up empty took its picture from a fallback.
  const miss = image.mode === "reuse" && !image.reuse?.borrowed;
  const className = `chip chip--image${href ? " chip--link" : ""}${miss ? " chip--image-miss" : ""}`;
  const label = `Picture: ${SOURCE[image.source]}${miss ? ", no gmgn.ai match" : ""}${href ? ", opens the coin on gmgn.ai" : ""}`;
  return (
    <HoverCard className="image-tip" content={<LaunchImageDetails image={image} />}>
      {(trigger) =>
        href ? (
          <a
            className={className}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={label}
            {...trigger}
          >
            <ImageIcon /> {CHIP[image.source]}
          </a>
        ) : (
          <button type="button" className={className} aria-label={label} {...trigger}>
            <ImageIcon /> {CHIP[image.source]}
          </button>
        )
      }
    </HoverCard>
  );
}

function LaunchImageDetails({ image }: { image: LaunchImage }) {
  const reuse = image.reuse;
  const borrowed = reuse?.borrowed ?? null;
  return (
    <div className="image-tip__body">
      <div className="image-tip__head">
        <span className="image-tip__title">{SOURCE[image.source]}</span>
        <span className="image-tip__mode">
          Mode <span className="image-tip__mode-name mono">{image.mode}</span>: {MODE[image.mode]}
        </span>
      </div>

      {reuse && (
        <section className="image-tip__section">
          <span className="image-tip__label">Searched gmgn.ai for</span>
          {reuse.queries.length > 0 ? (
            <ul className="image-tip__queries">
              {reuse.queries.map((q) => (
                <li key={q} className="image-tip__query mono">
                  {q}
                </li>
              ))}
            </ul>
          ) : (
            <span className="image-tip__note">The search failed before it ran.</span>
          )}
        </section>
      )}

      {borrowed && (
        <section className="image-tip__section">
          <span className="image-tip__label">Copied from</span>
          <div className="image-tip__coin">
            <span className="image-tip__symbol">${borrowed.symbol}</span>
            <span className="image-tip__name">{borrowed.name}</span>
            <span className="image-tip__chain">{borrowed.chain}</span>
          </div>
          <dl className="image-tip__facts">
            <div>
              <dt>Match</dt>
              {/* A ticker match names the ticker the launch took; older records matched any searched word. */}
              <dd>{borrowed.tier === "name" ? "Same name" : borrowed.ticker ? "Same ticker" : "One word only"}</dd>
            </div>
            <div>
              <dt>ATH mcap</dt>
              <dd>{formatUsd(borrowed.athMarketCapUsd, { compact: true })}</dd>
            </div>
            <div>
              <dt>Holders</dt>
              <dd>{formatCount(borrowed.holders)}</dd>
            </div>
          </dl>
        </section>
      )}

      {reuse && !borrowed && reuse.queries.length > 0 && (
        <p className="image-tip__note">
          Nothing usable came back from gmgn.ai, so the launch fell back to the {SOURCE[image.source].toLowerCase()}.
        </p>
      )}
    </div>
  );
}
