import type { TokenView } from "../../../src/dashboard/types.js";
import { ChainIcon, LongIcon, XIcon } from "./Icons.js";

interface Props {
  links: TokenView["links"];
}

/** Outbound links for a token: the tweet that triggered it, its long.xyz page, and the launch transaction. */
export function TokenLinks({ links }: Props) {
  return (
    <div className="token-links" role="group" aria-label="Links">
      <a className="chip chip--link" href={links.tweet} target="_blank" rel="noopener noreferrer" title="Trigger tweet">
        <XIcon /> Tweet
      </a>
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
