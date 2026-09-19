import type { RulesCostInput } from "../../../src/config/pricing.js";
import type { RulesView } from "../../../src/dashboard/types.js";

/** What the cost estimate needs from the rules file: each rule's image mode, the meme checks, and the caps. */
export function rulesCostInput(view: RulesView | null): RulesCostInput | null {
  if (!view) return null;
  return {
    modes: view.rules.map((r) => r.image ?? "cached"),
    memeRules: view.rules.filter((r) => r.requireMeme).length,
    maxPerHour: view.defaults?.maxPerHour,
    maxPerDay: view.defaults?.maxPerDay,
  };
}
