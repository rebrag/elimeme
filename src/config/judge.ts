/**
 * The funny judgement's bar. Pure data with no Node imports, so the dashboard bundle can quote the same number
 * the bot enforces (the bot's Claude client lives in brain/claude.ts, which the browser cannot load).
 */

/** The score (1 to 10) an idea needs before anything is drawn, uploaded or sent. Below it the launch is refused. */
export const LAUNCH_SCORE_MIN = 7;

/** Whether an idea clears the bar: the judge must say launch and the score must reach the threshold. */
export function clearsBar(idea: { launch: boolean; score: number }, threshold: number = LAUNCH_SCORE_MIN): boolean {
  return idea.launch && idea.score >= threshold;
}
