/**
 * Generates and caches one image per rule keyword so launches never wait on image generation.
 *   npm run pregenerate            -> only missing images
 *   npm run pregenerate -- --force -> regenerate all
 */
import { loadEnv } from "../src/config/env.js";
import { loadRules } from "../src/config/rules.js";
import { ensureRulesFile, resolveRulesFile } from "../src/config/rules-file.js";
import { ImageService } from "../src/brain/images.js";
import { logger } from "../src/logger.js";

const env = loadEnv();
const force = process.argv.includes("--force");
const rulesFile = resolveRulesFile(env);
await ensureRulesFile(rulesFile);
const rules = await loadRules(rulesFile);
const images = new ImageService(env.CACHE_DIR, logger, env.OPENAI_API_KEY, env.IMAGE_MODEL);
if (!images.canGenerate) {
  console.error("OPENAI_API_KEY is not set; nothing to do");
  process.exit(1);
}
const seen = new Set<string>();
for (const rule of rules.rules) {
  if (!rule.keyword || seen.has(rule.keyword)) continue;
  seen.add(rule.keyword);
  if (!force && (await images.cached(rule.keyword))) {
    console.log(`cached  ${rule.keyword}`);
    continue;
  }
  console.log(`generating ${rule.keyword} (${rule.pair.name})...`);
  await images.generate(rule.keyword, rule.pair.name);
  console.log(`done    ${rule.keyword} -> ${images.cachePath(rule.keyword)}`);
}
