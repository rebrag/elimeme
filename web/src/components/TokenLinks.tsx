import type { TokenView } from "../../../src/dashboard/types.js";
import { ChainIcon, LongIcon, XIcon } from "./Icons.js";
import { TweetTooltip } from "./TweetTooltip.js";

interface Props {
  /**
   * A launched token has all four; a refused idea has only the tweet, since no token exists. A launch made outside
   * the bot may have no tweet on record (null), and then shows no Tweet link.
   */
  links: { tweet: string | null; long?: string; explorer?: string; x?: string | null };
  /** Content of the trigger tweet for the hover preview; null shows an "unavailable" note instead. */
  tweet: TokenView["tweet"];
}

/** Outbound links for a token: the tweet that triggered it (with a hover preview), its long.xyz page, and the launch transaction. */
export function TokenLinks({ links, tweet }: Props) {
  const tweetUrl = links.tweet;
  return (
    <div className="token-links" role="group" aria-label="Links">
      {tweetUrl && (
        <TweetTooltip tweet={tweet} url={tweetUrl} postedAt={tweet?.createdAt}>
          {(hover) => (
            <a className="chip chip--link" href={tweetUrl} target="_blank" rel="noopener noreferrer" {...hover}>
              <XIcon /> Tweet
            </a>
          )}
        </TweetTooltip>
      )}
      {links.long && (
        <a
          className="chip chip--link"
          href={links.long}
          target="_blank"
          rel="noopener noreferrer"
          title="Token on long.xyz"
        >
          <LongIcon /> long.xyz
        </a>
      )}
      {links.explorer && (
        <a
          className="chip chip--link"
          href={links.explorer}
          target="_blank"
          rel="noopener noreferrer"
          title="Launch transaction on Blockscout"
        >
          <ChainIcon /> Explorer
        </a>
      )}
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
