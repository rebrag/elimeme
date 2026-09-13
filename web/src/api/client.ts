import type { ApiError, ClaimRecord, FeesView, Portfolio, TokenView } from "../../../src/dashboard/types.js";

/** Marks requests as coming from this page; the server refuses mutations without it. */
const HEADERS = { "X-Requested-With": "elimeme-dashboard", Accept: "application/json" };

export class ApiClientError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly claim?: ClaimRecord,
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
    throw new ApiClientError(err.error ?? `${res.status} ${res.statusText}`, res.status, err.code, err.claim);
  }
  return body as T;
}

export const api = {
  portfolio: (fresh: boolean, signal?: AbortSignal) =>
    request<Portfolio>(`/api/portfolio${fresh ? "?fresh=1" : ""}`, signal ? { signal } : {}),
  token: (address: string) => request<TokenView>(`/api/tokens/${address}`),
  claim: (address: string) => request<{ claim: ClaimRecord }>(`/api/tokens/${address}/claim`, { method: "POST" }),
  claimStatus: (id: string) => request<ClaimRecord>(`/api/claims/${id}`),
  claims: () => request<ClaimRecord[]>("/api/claims"),
  refreshFees: (address: string) => request<FeesView | null>(`/api/tokens/${address}/fees/refresh`, { method: "POST" }),
};
