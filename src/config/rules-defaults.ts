/**
 * What a rule gets when neither it nor the file's `defaults:` block says otherwise. Kept apart from the loader so the
 * dashboard (which cannot import node modules) shows the same figures the bot applies.
 */
export const RULE_DEFAULTS = {
  /** Minutes one author must wait between launches. */
  cooldownMinutes: 10,
  /** Minutes one rule must wait between launches. */
  ruleCooldownMinutes: 30,
} as const;
