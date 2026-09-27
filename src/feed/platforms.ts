/**
 * The platforms j7tracker mixes into one feed. X is the only one rules can fire on; the rest are shown and can
 * be deployed from by hand. Shared with the web bundle, so nothing here may pull in Node modules.
 */
export const FEED_PLATFORMS = ["x", "truth", "instagram", "tiktok", "youtube", "bsq", "telegram", "other"] as const;
export type FeedPlatform = (typeof FEED_PLATFORMS)[number];

/** How each platform is named on screen. */
export const PLATFORM_NAMES: Record<FeedPlatform, string> = {
  x: "X",
  truth: "Truth Social",
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
  bsq: "Binance Square",
  telegram: "Telegram",
  other: "Other",
};

export function isFeedPlatform(value: unknown): value is FeedPlatform {
  return typeof value === "string" && (FEED_PLATFORMS as readonly string[]).includes(value);
}

/** The platform a post's link points at; undefined when the host names none of them. */
export function platformOfUrl(url: string): FeedPlatform | undefined {
  let host: string;
  let path: string;
  try {
    const parsed = new URL(url);
    host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    path = parsed.pathname.toLowerCase();
  } catch {
    return undefined;
  }
  if (host === "x.com" || host === "twitter.com" || host.endsWith(".x.com") || host.endsWith(".twitter.com"))
    return "x";
  if (host === "truthsocial.com" || host.endsWith(".truthsocial.com")) return "truth";
  if (host === "instagram.com" || host.endsWith(".instagram.com")) return "instagram";
  if (host === "tiktok.com" || host.endsWith(".tiktok.com")) return "tiktok";
  if (host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be") return "youtube";
  if ((host === "binance.com" || host.endsWith(".binance.com")) && path.includes("/square")) return "bsq";
  if (host === "t.me" || host === "telegram.me" || host === "telegram.org") return "telegram";
  return undefined;
}
