import type { Portfolio } from "../../../src/dashboard/types.js";
import { api } from "../api/client.js";
import { Poller, usePoller, type PollSnapshot, type PollState } from "./poller.js";

const POLL_MS = 15_000;

export type PortfolioSnapshot = PollSnapshot<Portfolio>;
export type PortfolioState = PollState<Portfolio>;

/** The portfolio poller for the whole page; a manual refresh bypasses the server cache. */
export const portfolioPoller = new Poller<Portfolio>((fresh, signal) => api.portfolio(fresh, signal), POLL_MS);

export function usePortfolio(): PortfolioState {
  return usePoller(portfolioPoller);
}
