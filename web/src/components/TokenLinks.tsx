import type { TokenView } from "../../../src/dashboard/types.js";
import { ChainIcon, LongIcon, XIcon } from "./Icons.js";
import { LaunchImageChip } from "./LaunchImageChip.js";
import { TweetTooltip } from "./TweetTooltip.js";

interface Props {
  /** A launch made outside the bot may have no tweet on record (null), and then shows no Tweet link. */
  links: TokenView["links"];
  /** Content of the trigger tweet for the hover preview; null shows an "unavailable" note instead. */
  tweet: TokenView["tweet"];
  /** How the launch got its picture; null (found on chain, or recorded before this was kept) shows no chip. */
  image: TokenView["launch"]["image"];
  /** Which versions decided the coin; null on older records, which then show no "Decided by" section. */
  decisions: TokenView["launch"]["decisions"];
}

/** The id in a status link, so a card whose tweet is not on record yet can still ask for it. */
function tweetIdOf(url: string): string | null {
  return /\/status\/(\d+)/.exec(url)?.[1] ?? null;
}

/**
 * Outbound links for a token: the tweet that triggered it (with a hover preview), its long.xyz page, the launch
 * transaction, and where its picture came from (linking the gmgn.ai coin a reused logo was copied from).
 */
export function TokenLinks({ links, tweet, image, decisions }: Props) {
  const tweetUrl = links.tweet;
  return (
    <div className="token-links" role="group" aria-label="Links">
      {tweetUrl && (
        <TweetTooltip
          tweet={tweet}
          url={tweetUrl}
          postedAt={tweet?.createdAt}
          kind={tweet?.kind}
          parent={tweet?.parent}
          stats={tweet?.stats}
          detailId={tweet?.id ?? tweetIdOf(tweetUrl)}
        >
          {(hover) => (
            <a className="chip chip--link" href={tweetUrl} target="_blank" rel="noopener noreferrer" {...hover}>
              <XIcon /> Tweet
            </a>
          )}
        </TweetTooltip>
      )}
      <a
        className="chip chip--link"
        href={links.long}
        target="_blank"
        rel="noopener noreferrer"
        title="Token on long.xyz"
      >
        <LongIcon /> long.xyz
      </a>
      <a
        className="chip chip--link"
        href={links.explorer}
        target="_blank"
        rel="noopener noreferrer"
        title="Launch transaction on Blockscout"
      >
        <ChainIcon /> Explorer
      </a>
      {image && <LaunchImageChip image={image} decisions={decisions} href={links.logoSource} />}
      {links.x && (
        <a
          className="chip chip--link"
          href={links.x}
          target="_blank"
          rel="noopener noreferrer"
          title="Social link from the token metadata"
        >
          <XIcon /> Social
        </a>
      )}
    </div>
  );
}
