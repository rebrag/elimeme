import type { ReactNode } from "react";
import { HoverCard, type TooltipTriggerProps } from "./HoverCard.js";
import { TweetPreview, type TweetPreviewProps } from "./TweetPreview.js";

export type { TooltipTriggerProps };

interface Props extends Omit<TweetPreviewProps, "children"> {
  /** Extra content under the tweet in the preview, such as what the bot made of it. */
  extra?: ReactNode;
  /** Renders the trigger element with the hover and focus handlers and the aria-describedby link. */
  children: (trigger: TooltipTriggerProps) => ReactNode;
}

/** Hover or focus the trigger to see the tweet as a card (see `HoverCard` for placement and closing). */
export function TweetTooltip({ children, extra, ...preview }: Props) {
  return (
    <HoverCard className="tweet-tip" content={<TweetPreview {...preview}>{extra}</TweetPreview>}>
      {children}
    </HoverCard>
  );
}
