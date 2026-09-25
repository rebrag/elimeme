import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { z } from "zod";

export const PairSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  /** long.xyz's grouping: native, stable, token, stock, etf, ... (open set; the site adds kinds). */
  kind: z.string().min(1),
  address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  decimals: z.number().int().nonnegative(),
  available: z.boolean().optional(),
  isNew: z.boolean().optional(),
  priceSource: z.string().optional(),
});
export type Pair = z.infer<typeof PairSchema>;

const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PAIRS_FILE = join(here, "pairs.json");

/** Whether the namer may pick this pair when the pair source leaves the choice to it. */
export function pairChoosable(pair: Pair): boolean {
  return pair.available !== false && pair.kind !== "stable";
}

/**
 * What the `namer` pair source lets Claude choose from: every pair long.xyz offers except stablecoins, which have
 * no company or subject to joke about. Order is the file's, so the prompt is stable and cacheable.
 */
export function pairChoices(pairs: Pair[]): Pair[] {
  return pairs.filter(pairChoosable);
}

export async function loadPairs(file: string = DEFAULT_PAIRS_FILE): Promise<Pair[]> {
  const raw = await readFile(file, "utf8");
  return z.array(PairSchema).parse(JSON.parse(raw));
}
