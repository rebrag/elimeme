import type {
  ApiError,
  BotOverview,
  ClaimRecord,
  DeployIdeas,
  DeployRecord,
  DeployRequest,
  FeedSnapshot,
  FeesView,
  InstanceView,
  Portfolio,
  RulesEdit,
  RulesView,
  SettingsSeeds,
  SettingsView,
  SpendRange,
  SpendView,
  StagedImage,
  SwapQuoteView,
  SwapRecord,
  SwapRequest,
  TickerCheck,
  TokenView,
  TweetView,
} from "../../../src/dashboard/types.js";

/** Marks requests as coming from this page; the server refuses mutations without it. */
const HEADERS = { "X-Requested-With": "elimeme-dashboard", Accept: "application/json" };
const JSON_HEADERS = { "Content-Type": "application/json" };

export class ApiClientError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly claim?: ClaimRecord,
    readonly swap?: SwapRecord,
    readonly logTail?: string[],
    readonly deploy?: DeployRecord,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { ...init, headers: { ...HEADERS, ...(init.headers ?? {}) } });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) {
    const err = (body ?? {}) as Partial<ApiError>;
    throw new ApiClientError(
      err.error ?? `${res.status} ${res.statusText}`,
      res.status,
      err.code,
      err.claim,
      err.swap,
      err.logTail,
      err.deploy,
    );
  }
  return body as T;
}

function postJson<T>(path: string, body: unknown, method = "POST"): Promise<T> {
  return request<T>(path, { method, headers: JSON_HEADERS, body: JSON.stringify(body) });
}

export const api = {
  portfolio: (fresh: boolean, signal?: AbortSignal) =>
    request<Portfolio>(`/api/portfolio${fresh ? "?fresh=1" : ""}`, signal ? { signal } : {}),
  token: (address: string) => request<TokenView>(`/api/tokens/${address}`),
  claim: (address: string) => request<{ claim: ClaimRecord }>(`/api/tokens/${address}/claim`, { method: "POST" }),
  claimStatus: (id: string) => request<ClaimRecord>(`/api/claims/${id}`),
  claims: () => request<ClaimRecord[]>("/api/claims"),
  refreshFees: (address: string) => request<FeesView | null>(`/api/tokens/${address}/fees/refresh`, { method: "POST" }),
  swaps: () => request<SwapRecord[]>("/api/swaps"),
  swapStatus: (id: string) => request<SwapRecord>(`/api/swaps/${id}`),
  swapQuote: (body: SwapRequest, signal?: AbortSignal) =>
    request<SwapQuoteView>("/api/swaps/quote", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    }),
  startSwap: (body: SwapRequest) =>
    request<{ swap: SwapRecord }>("/api/swaps", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) }),

  spend: (range: SpendRange, signal?: AbortSignal) =>
    request<SpendView>(`/api/spend?range=${range}`, signal ? { signal } : {}),

  /** The dashboard's feed as it stands; the page normally follows the event stream instead (see useFeed). */
  feed: (signal?: AbortSignal) => request<FeedSnapshot>("/api/feed", signal ? { signal } : {}),

  /** A post in full (counts, blue check, the quoted or answered post); 404 when X will not serve it. */
  tweet: (id: string, signal?: AbortSignal) => request<TweetView>(`/api/tweets/${id}`, signal ? { signal } : {}),

  // Manual deploys.
  deploys: () => request<DeployRecord[]>("/api/deploy"),
  deployStatus: (id: string) => request<DeployRecord>(`/api/deploy/${id}`),
  startDeploy: (body: DeployRequest) => postJson<{ deploy: DeployRecord }>("/api/deploy", body),
  checkTicker: (ticker: string, signal?: AbortSignal) =>
    request<TickerCheck>(`/api/deploy/ticker/${encodeURIComponent(ticker)}`, signal ? { signal } : {}),
  deployIdeas: (tweetId: string, pair?: string) =>
    postJson<DeployIdeas>("/api/deploy/ideas", pair === undefined ? { tweetId } : { tweetId, pair }),
  stageImageUrl: (url: string, source: "tweet" | "parent" | "avatar" | "url") =>
    postJson<StagedImage>("/api/deploy/images/url", { url, source }),
  uploadImage: (file: File) => {
    // No content type of our own: the browser sets the multipart boundary.
    const form = new FormData();
    form.append("file", file);
    return request<StagedImage>("/api/deploy/images/upload", { method: "POST", body: form });
  },
  generateImage: (tweetId: string, scene: string, pair: string) =>
    postJson<StagedImage>("/api/deploy/images/generate", { tweetId, scene, pair }),
  findLogos: (tweetId: string, name: string, ticker: string) =>
    postJson<StagedImage[]>("/api/deploy/images/logos", { tweetId, name, ticker }),

  // The bot process, its settings, and its rules.
  bot: (signal?: AbortSignal) => request<BotOverview>("/api/bot", signal ? { signal } : {}),
  startBot: () => request<{ instance: InstanceView }>("/api/bot/start", { method: "POST" }),
  stopBot: (pid: number, drainTimeoutMs?: number) =>
    postJson<{ pid: number; requestedAt: string }>("/api/bot/stop", { pid, drainTimeoutMs }),
  killBot: (pid: number) => postJson<{ pid: number }>("/api/bot/kill", { pid }),
  restartBot: () => request<{ instance: InstanceView }>("/api/bot/restart", { method: "POST" }),
  forgetBot: (pid: number) => request<null>(`/api/bot/instances/${pid}`, { method: "DELETE" }),
  botLog: (pid: number | null, lines: number) =>
    request<{ file: string; lines: string[] }>(`/api/bot/log?lines=${lines}${pid === null ? "" : `&pid=${pid}`}`),
  settings: () => request<SettingsView>("/api/settings"),
  saveSettings: (revision: number, patch: Partial<SettingsSeeds>) =>
    postJson<SettingsView>("/api/settings", { revision, patch }, "PUT"),
  rules: () => request<RulesView>("/api/rules"),
  saveRules: (edit: RulesEdit) => postJson<RulesView>("/api/rules", edit, "PUT"),
  saveRulesRaw: (etag: string, raw: string) => postJson<RulesView>("/api/rules/raw", { etag, raw }, "PUT"),
};
