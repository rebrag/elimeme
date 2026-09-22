/**
 * The funny judgement's bar. Pure data with no Node imports, so the dashboard bundle can quote the same number
 * the bot enforces (the bot's Claude client lives in brain/claude.ts, which the browser cannot load).
 */

/**
 * The score (1 to 10) an idea needs before anything is drawn, uploaded or sent, unless the rule sets its own
 * `minScore`. Below it the launch is refused.
 */
export const LAUNCH_SCORE_MIN = 7;

/**
 * Whether an idea clears the bar. The score alone decides, so a rule can lower the bar (`minScore: 5`) or
 * switch the judge off (`minScore: 0`, for an author whose audience buys whatever they post); the model's own
 * `launch` flag is its reading of the default bar and is kept for the log.
 */
export function clearsBar(idea: { score: number }, threshold: number = LAUNCH_SCORE_MIN): boolean {
  return idea.score >= threshold;
}
