/**
 * Refreshes src/config/pairs.json from the live app.long.xyz bundle.
 * Cloudflare may challenge non-browser clients; if so, save the chunk from DevTools and pass its path:
 *   npm run extract-pairs -- ./chunk.js
 */
import { readFile, writeFile } from "node:fs/promises";
import { DEFAULT_PAIRS_FILE, PairSchema, type Pair } from "../src/config/pairs.js";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
const headers = {
  "User-Agent": UA,
  Accept: "*/*",
  "Accept-Language": "en-US,en;q=0.9",
  Referer: "https://app.long.xyz/",
  "Sec-Fetch-Dest": "script",
  "Sec-Fetch-Mode": "no-cors",
  "Sec-Fetch-Site": "same-origin",
};

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers });
  const text = await res.text();
  if (!res.ok || text.includes("Just a moment")) throw new Error(`blocked fetching ${url} (${res.status})`);
  return text;
}

function parseTable(js: string): Pair[] {
  const start = js.indexOf('r=[o("ETH"');
  if (start < 0) return [];
  const end = js.indexOf("];", start);
  const body = js.slice(start + 3, end + 1);
  const re =
    /o\("([^"]+)","([^"]+)","([^"]+)",(a\.zeroAddress|"0x[a-fA-F0-9]{40}"),(\d+),(void 0|"0x[a-fA-F0-9]{40}")(?:,(\{[^}]*\}))?\)/g;
  const rows: Pair[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const extra = m[7] ?? "";
    const price = /priceSource:"([^"]+)"/.exec(extra);
    rows.push(
      PairSchema.parse({
        symbol: m[1],
        name: m[2],
        kind: m[3],
        address:
          m[4] === "a.zeroAddress" ? "0x0000000000000000000000000000000000000000" : (m[4] as string).slice(1, -1),
        decimals: Number(m[5]),
        ...(extra.includes("available:!1") ? { available: false } : {}),
        ...(extra.includes("isNew:!0") ? { isNew: true } : {}),
        ...(price ? { priceSource: price[1] } : {}),
      }),
    );
  }
  return rows;
}

const localFile = process.argv[2];
let rows: Pair[] = [];
if (localFile) {
  rows = parseTable(await readFile(localFile, "utf8"));
} else {
  const html = await fetchText("https://app.long.xyz/");
  const chunks = [...new Set(html.match(/\/_next\/static\/chunks\/[a-z0-9]+\.js/g) ?? [])];
  for (const path of chunks) {
    rows = parseTable(await fetchText(`https://app.long.xyz${path}`));
    if (rows.length > 0) break;
  }
}
if (rows.length === 0) throw new Error("pair table not found");
await writeFile(DEFAULT_PAIRS_FILE, `${JSON.stringify(rows, null, 2)}\n`);
console.log(`wrote ${rows.length} pairs to ${DEFAULT_PAIRS_FILE}`);
