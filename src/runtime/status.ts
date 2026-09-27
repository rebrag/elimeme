/**
 * What a running bot says about itself. index.ts updates it as things happen; the heartbeat snapshots it into the
 * registry every second. Nothing here touches the disk.
 */
import type {
  BotMode,
  CheckResult,
  FeedOutcome,
  FeedTweet,
  InstancePhase,
  InstanceRecord,
  Settings,
} from "../dashboard/types.js";
import type { TweetEvent } from "../feed/types.js";

/** How many feed tweets the registry record keeps; the record is rewritten every second, so this stays small. */
export const FEED_RECENT_LIMIT = 50;
/** Tweet text longer than this is cut in the record; the dashboard preview clips it anyway. */
const FEED_TEXT_LIMIT = 500;

function clip(text: string): string {
  return text.length > FEED_TEXT_LIMIT ? `${text.slice(0, FEED_TEXT_LIMIT - 1)}…` : text;
}

/** A feed tweet the way the registry record and the dashboard's own feed both carry it: clipped, nulls for blanks. */
export function feedTweetOf(tweet: TweetEvent): Omit<FeedTweet, "rule" | "outcome" | "detail"> {
  return {
    id: tweet.id,
    url: tweet.url,
    text: clip(tweet.text),
    authorName: tweet.authorName,
    authorHandle: tweet.authorHandle,
    avatarUrl: tweet.avatarUrl ?? null,
    verified: tweet.verified ?? false,
    mediaUrls: tweet.mediaUrls.slice(0, 4),
    videoUrls: (tweet.videoUrls ?? []).slice(0, 4),
    kind: tweet.kind,
    platform: tweet.platform ?? "x",
    originalAuthor: tweet.originalAuthor
      ? {
          handle: tweet.originalAuthor.handle,
          name: tweet.originalAuthor.name,
          avatarUrl: tweet.originalAuthor.avatarUrl ?? null,
          verified: tweet.originalAuthor.verified ?? false,
        }
      : null,
    label: tweet.label ?? null,
    followers: tweet.followers ?? null,
    joinedAt: tweet.joinedAt ?? null,
    createdAt: tweet.createdAt.toISOString(),
    receivedAt: tweet.receivedAt.toISOString(),
    parent: tweet.parent
      ? {
          id: tweet.parent.id,
          url: tweet.parent.url,
          authorHandle: tweet.parent.authorHandle,
          authorName: tweet.parent.authorName,
          avatarUrl: tweet.parent.avatarUrl ?? null,
          verified: tweet.parent.verified ?? false,
          createdAt: tweet.parent.createdAt ?? null,
          text: clip(tweet.parent.text),
          mediaUrls: tweet.parent.mediaUrls.slice(0, 4),
          stats: tweet.parent.stats ?? null,
        }
      : null,
  };
}

export type InstanceIdentity = Pick<
  InstanceRecord,
  | "instanceId"
  | "launchId"
  | "pid"
  | "startedAt"
  | "cwd"
  | "stateDir"
  | "rulesFile"
  | "cacheDir"
  | "logFile"
  | "wallet"
  | "envLive"
  | "build"
>;

export class BotStatus {
  phase: InstancePhase = "starting";
  mode: BotMode = "dry-run";
  effectiveMode: BotMode = "dry-run";
  pairSource: InstanceRecord["pairSource"] = "rule";
  tickerSource: InstanceRecord["tickerSource"] = "punchline";
  nameSource: InstanceRecord["nameSource"] = "around-ticker";
  imageSource: InstanceRecord["imageSource"] = "rules";
  reuseMissPolicy: InstanceRecord["reuseMissPolicy"] = "fallback";
  settings: InstanceRecord["settings"] = { revision: 0, appliedAt: null, error: null, liveRefused: null };
  rules: InstanceRecord["rules"];
  feed: Omit<InstanceRecord["feed"], "handles"> = {
    connected: false,
    connectedAt: null,
    lastEventAt: null,
    lastTweetAt: null,
    tracking: { checkedAt: null, untracked: [], error: null },
  };
  /** Every author the feed has delivered, backlog included; published sorted so the record is stable. */
  private readonly handles = new Set<string>();
  inFlight = 0;
  /** Newest first. */
  recentTweets: FeedTweet[] = [];
  checks: CheckResult[] = [];
  lastError: InstanceRecord["lastError"] = null;

  constructor(
    private readonly identity: InstanceIdentity,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.rules = { file: identity.rulesFile, mtimeMs: null, count: 0, valid: true, error: null, loadedAt: null };
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  setPhase(phase: InstancePhase): void {
    this.phase = phase;
  }

  /** Records the settings in force and, separately, whether reading the latest file or going live failed. */
  applySettings(
    settings: Settings,
    effectiveMode: BotMode,
    problems: { error?: string | null; liveRefused?: string | null } = {},
  ): void {
    this.mode = settings.mode;
    this.effectiveMode = effectiveMode;
    this.pairSource = settings.pairSource;
    this.tickerSource = settings.tickerSource;
    this.nameSource = settings.nameSource;
    this.imageSource = settings.imageSource;
    this.reuseMissPolicy = settings.reuseMissPolicy;
    this.settings = {
      revision: settings.revision,
      appliedAt: this.stamp(),
      error: problems.error ?? null,
      liveRefused: problems.liveRefused ?? null,
    };
  }

  /** The latest settings.json could not be used; what was applied before stays, with the reason attached. */
  settingsRejected(error: string): void {
    this.settings = { ...this.settings, error };
  }

  rulesLoaded(mtimeMs: number | null, count: number): void {
    this.rules = { ...this.rules, mtimeMs, count, valid: true, error: null, loadedAt: this.stamp() };
  }

  rulesRejected(mtimeMs: number | null, error: string): void {
    this.rules = { ...this.rules, mtimeMs, valid: false, error };
  }

  feedConnected(connected: boolean): void {
    const at = this.stamp();
    this.feed = { ...this.feed, connected, connectedAt: connected ? at : this.feed.connectedAt, lastEventAt: at };
  }

  /**
   * The history the feed sends right after connect. Those posts never launch and stay out of the recent list,
   * but their authors prove which accounts j7tracker carries.
   */
  backlogSeen(tweets: readonly TweetEvent[]): void {
    this.feed = { ...this.feed, lastEventAt: this.stamp() };
    for (const t of tweets) this.handles.add(t.authorHandle.toLowerCase());
  }

  /** The rules were compared with j7tracker's account list; these handles are the ones the feed will not deliver. */
  trackingChecked(untracked: readonly { handle: string; reason: string }[]): void {
    this.feed = {
      ...this.feed,
      tracking: { checkedAt: this.stamp(), untracked: untracked.map((u) => ({ ...u })), error: null },
    };
  }

  /** The comparison itself failed; what the last successful pass found stays on show with the error beside it. */
  trackingFailed(error: string): void {
    this.feed = { ...this.feed, tracking: { ...this.feed.tracking, error } };
  }

  /** A tweet came off the feed: it joins the recent list as unmatched until `tweetOutcome` says otherwise. */
  tweetSeen(tweet: TweetEvent): void {
    const at = this.stamp();
    this.feed = { ...this.feed, lastEventAt: at, lastTweetAt: at };
    this.handles.add(tweet.authorHandle.toLowerCase());
    const entry: FeedTweet = { ...feedTweetOf(tweet), rule: null, outcome: "unmatched", detail: null };
    this.recentTweets = [entry, ...this.recentTweets.filter((t) => t.id !== tweet.id)].slice(0, FEED_RECENT_LIMIT);
  }

  /** What became of a tweet seen earlier; a tweet that already fell off the list is ignored. */
  tweetOutcome(id: string, outcome: FeedOutcome, extra: { rule?: string; detail?: string | null } = {}): void {
    this.recentTweets = this.recentTweets.map((t) =>
      t.id === id
        ? { ...t, outcome, rule: extra.rule ?? t.rule, detail: extra.detail === undefined ? t.detail : extra.detail }
        : t,
    );
  }

  launchStarted(): void {
    this.inFlight += 1;
  }

  launchFinished(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
  }

  failed(message: string): void {
    this.lastError = { at: this.stamp(), message };
  }

  setChecks(checks: CheckResult[]): void {
    this.checks = checks;
  }

  snapshot(): InstanceRecord {
    return {
      version: 1,
      ...this.identity,
      heartbeatAt: this.stamp(),
      phase: this.phase,
      mode: this.mode,
      effectiveMode: this.effectiveMode,
      pairSource: this.pairSource,
      tickerSource: this.tickerSource,
      nameSource: this.nameSource,
      imageSource: this.imageSource,
      reuseMissPolicy: this.reuseMissPolicy,
      settings: { ...this.settings },
      rules: { ...this.rules },
      feed: {
        ...this.feed,
        tracking: { ...this.feed.tracking, untracked: this.feed.tracking.untracked.map((u) => ({ ...u })) },
        handles: [...this.handles].sort(),
      },
      inFlight: this.inFlight,
      recentTweets: this.recentTweets.map((t) => ({
        ...t,
        mediaUrls: [...t.mediaUrls],
        videoUrls: [...t.videoUrls],
        parent: t.parent ? { ...t.parent, mediaUrls: [...t.parent.mediaUrls] } : null,
      })),
      checks: this.checks.map((c) => ({ ...c })),
      lastError: this.lastError ? { ...this.lastError } : null,
      build: { ...this.identity.build },
    };
  }
}
