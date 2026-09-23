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

export async function loadPairs(file: string = DEFAULT_PAIRS_FILE): Promise<Pair[]> {
  const raw = await readFile(file, "utf8");
  return z.array(PairSchema).parse(JSON.parse(raw));
}
