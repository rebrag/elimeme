import type { ReactElement, SVGProps } from "react";
import { PLATFORM_NAMES, type FeedPlatform } from "../../../src/feed/platforms.js";
import {
  BinanceIcon,
  GlobeIcon,
  InstagramIcon,
  TelegramIcon,
  TikTokIcon,
  TruthIcon,
  XIcon,
  YouTubeIcon,
} from "./Icons.js";

const ICONS: Record<FeedPlatform, (props: SVGProps<SVGSVGElement>) => ReactElement> = {
  x: XIcon,
  truth: TruthIcon,
  instagram: InstagramIcon,
  tiktok: TikTokIcon,
  youtube: YouTubeIcon,
  bsq: BinanceIcon,
  telegram: TelegramIcon,
  other: GlobeIcon,
};

/** The platform's mark, colored by its `platform-<id>` class. */
export function PlatformIcon({ platform, className, ...props }: { platform: FeedPlatform } & SVGProps<SVGSVGElement>) {
  const Icon = ICONS[platform];
  return (
    <Icon
      className={`platform platform--${platform}${className ? ` ${className}` : ""}`}
      aria-label={PLATFORM_NAMES[platform]}
      role="img"
      {...props}
    />
  );
}

/** The small pill a non-X row carries after the handle. */
export function PlatformPill({ platform }: { platform: FeedPlatform }) {
  return (
    <span className={`feed__platform feed__platform--${platform}`} title={PLATFORM_NAMES[platform]}>
      <PlatformIcon platform={platform} aria-hidden="true" role={undefined} />
      {PLATFORM_NAMES[platform]}
    </span>
  );
}
