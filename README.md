# elimeme

Tweet-triggered coin launcher for [long.xyz](https://app.long.xyz) on Robinhood Chain.
It watches the j7tracker live tweet feed and, when a tweet matches a rule, launches a coin paired with the right Robinhood stock token within seconds.

No browser automation is involved.
The bot calls the same three long.xyz backend endpoints the web app uses, then signs and broadcasts the prepared launch transaction with a dedicated hot wallet.

## How a launch works

1. j7tracker pushes a tweet over its socket feed.
2. `rules.yaml` decides whether it fires and which pair (numeraire) to use.
3. For a reply or quote, the parent post's text and pictures are looked up so the coin can be about the exchange.
4. Claude names the coin, proposes tickers, describes a logo scene, and classifies the tweet image (animal? meme?).
5. The image follows the rule's `image` mode: a fresh gpt-image-1 picture for this tweet, the tweet's own image, or the pre-generated picture for the rule's keyword.
6. The first available ticker is picked on-chain.
7. Image and metadata are uploaded to IPFS through long.xyz, then long.xyz prepares the launch calldata.
8. In dry-run mode the payload is logged. In live mode the transaction is sent and confirmed.

## Accounts you need

| What                                   | Where                                                | Why                                                                                                   |
| -------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Anthropic API key                      | console.anthropic.com                                | Coin naming and the animal check (two short Sonnet calls per launch)                                  |
| OpenAI API key                         | platform.openai.com                                  | gpt-image-1 images; optional if every rule has a `fallbackImage`                                      |
| j7tracker login                        | discord.gg/j7tracker hands out free credentials      | The live tweet feed. Only needed for `npm run dev`, not for dry runs                                  |
| Hot wallet with ETH on Robinhood Chain | `npm run gen-wallet`, then bridge a little ETH to it | Signs the launch tx. Gas is tiny (a launch costs well under 0.002 ETH); 0.01 ETH covers many launches |

long.xyz itself needs no account: the bot signs in with the hot wallet through Privy on first use.

## Setup

```bash
npm install
cp .env.example .env
```

Fill in `.env`:

- `HOT_WALLET_PRIVATE_KEY`: a fresh wallet funded with a small amount of ETH on Robinhood Chain (chain id 4663).
- `ANTHROPIC_API_KEY` and `OPENAI_API_KEY`.
- `J7_JWT`: see below.
- Keep `LIVE=false` until a dry run looks right.

### Getting the j7tracker JWT

j7tracker's login page uses Cloudflare Turnstile, so the bot cannot log in by itself.
Log in once in a normal browser with "Remember me" checked, open DevTools, and copy the session JWT.
It is the value the site sends as `session_id` or as the `Authorization: Bearer` header on its API calls.
Paste it into `J7_JWT`.
When it expires the bot logs an auth error and you repeat this step.

### How the feed works

The bot connects the way the web app does: a websocket-only socket.io connection to `https://nyc.j7tracker.io` with the JWT in the auth payload, followed by a `user_connected` emit.
On connect the server sends `initialTweets` (the last 100 tweets); these are marked as seen and never launched.
Live posts arrive on the `tweet` event with `author.handle`, `text`, `isRetweet` / `isQuote` / `isReply` flags, `media.images`, and `tweetUrl`.
Non-Twitter items (type `EXTERNAL`, e.g. Instagram) are ignored.

The feed carries every account j7tracker tracks, so a rule only fires if that account is in the feed.
If a handle you care about never shows up, add it to your watched accounts in the j7tracker UI.

Test the feed alone, without Privy or the wallet:

```bash
npm run feed-test -- --seconds 60
```

Raw events are written to `test/fixtures/captured/` (gitignored) for inspection.

### Privy session for long.xyz

long.xyz's prepare-launch endpoint needs a Privy user token.
The bot signs a Sign-In With Ethereum message with the hot wallet and exchanges it for a token automatically.
Tokens are cached in `cache/privy.json` and refreshed before they expire.

If Privy rejects the headless login with a captcha error, connect the hot wallet to app.long.xyz once in a browser, then copy `privy:refresh_token` from localStorage and seed the cache:

```bash
npx tsx -e "import('./src/app.js').then(async m=>{const a=await m.buildApp();await a.privy.seedRefreshToken(process.argv[1]);console.log('ok')})" <refresh_token>
```

## Rules

Edit `rules.yaml`. Two rule types:

- `account`: fires on every original tweet from `handle`, paired with `pair`.
- `keyword`: fires when the tweet text matches `pattern` (case-insensitive regex), optionally limited to `handles`.

`pair` is a symbol from `src/config/pairs.json` (NVDA, TSLA, AAPL, SPCX, ...) or a 0x address.
`keyword` is the visual theme for the pre-generated image.
Replies, retweets, and quotes are ignored unless a rule opts in.
`cooldownMinutes` prevents one account from launching repeatedly.

A keyword rule without `handles` fires on every account in the feed, which is mostly news outlets.
That produced a stream of dull "mention" coins, so the shipped rules only watch the accounts themselves.

Per-rule gates and image policy:

- `requireImage: true` fires only when the tweet carries an image.
- `requireMeme: true` fires only when Claude judges the tweet image to be a meme (a joke image, image macro, edited gag, cartoon), not a plain photo or screenshot.
- `image: cached` (default) uses the pre-generated picture for `keyword`; a tweet photo of an animal wins if present.
- `image: generate` makes a fresh gpt-image-1 picture per tweet: the tweet's own picture (or the parent post's) redrawn as a logo when there is one, otherwise the scene Claude describes for the coin. The cache is never reused; each picture is kept under `cache/images/generated/`.
- `image: tweet` uses the tweet's own image as posted.
- `image: reuse` copies the logo of an existing coin with the same name, the way a trader would from gmgn.ai's search bar.
  gmgn re-hosts every launchpad's token pictures, so one search covers pump.fun, bonk, four.meme and earlier long.xyz launches.
  What gets searched is the ticker's word: a ticker is one word, and when it is the name's words run together ("DIDITAGAIN" for "Did It Again") the longest word is used ("again"); the name run together ("diditagain") and the alternate tickers are searched too.
  A compound ticker is kept whole when it ends in a listed exception such as "maxxing", a number ("GPT6"), or an animal ("ELONDOG"); that list lives in `src/config/ticker-suffixes.ts` and is meant to be extended.
  A coin whose name is the idea's name ranks first, then coins whose symbol or name is the searched word; within a tier the highest all-time-high market cap wins, and it must have reached `REUSE_MIN_ATH_MCAP` (default $25k) to count as proven.
  The search plus download share `REUSE_IMAGE_TIMEOUT_MS` (about half a second in practice, 5s cap); on a miss the rule falls back like `cached`.
  Each reused picture is kept under `cache/images/reused/`.
  `npm run find-image -- "Jensen Huang"` shows what a rule would pick for a name.

Replies and quotes carry only the parent post's id in the feed.
The launcher fetches the parent's text and pictures through X's public embed endpoint (about a second, best effort) so a reply like "Yes" is named after the exchange rather than the word.

Refresh the pair list from the live site with `npm run extract-pairs`.

## Running

```bash
npm run probe            # no .env needed: RPC, factory reads, long.xyz API, Privy nonce
npm run check            # RPC, wallet, factory, long.xyz API, images
npm run check -- --privy # also exercises the Privy login
npm run pregenerate      # cache one image per rule keyword
npm run find-image -- "Jensen Huang" --all   # which existing gmgn coin's logo an `image: reuse` rule would copy
npm run dry-launch -- --handle elonmusk --text "Cybertruck now comes in pink"
npm run dry-launch -- --handle elonmusk --text "Yes" --parent 2098858181510259151   # a reply; the parent is looked up
npm run dry-launch -- --handle realdonaldtrump --text "..." --image https://pbs.twimg.com/media/....jpg
npm run dry-launch -- --handle natan_benish --text-file post.txt --parent <id>     # multi-line text from a file
npm run name-probe -- --handle natan_benish --pair ANTHROPICx1L --text-file post.txt --runs 4   # naming only, no launch
npm run dev              # connect to the feed (dry-run unless LIVE=true)
```

`dry-launch` runs the whole pipeline for a synthetic tweet, including IPFS uploads and the prepare-launch call, and stops before sending unless `LIVE=true`.
On Windows a multi-line `--text` is cut at the first newline, so pass long posts with `--text-file`.
`name-probe` only asks Claude for the coin idea, several times, so a naming rule or a new account's pair can be tuned without spending launches.
Once the dry runs look right, set `LIVE=true` and start `npm run dev`.
The bot refuses to start live if any startup check fails.

## Layout

```
src/config     env, rules.yaml loader, pairs.json
src/feed       j7tracker socket client and payload normalizer
src/rules      rule matcher
src/brain      Claude naming and animal check, gpt-image-1 images, gmgn logo reuse
src/long       long.xyz API, Privy session, factory reads, launch orchestrator, chain
src/guard      dry-run gate, cooldowns, optional global caps
src/store      persisted state (seen tweets, launches, cooldowns)
scripts        check, dry-launch, pregenerate-images, find-image, extract-pairs
```

## Notes

- api.long.xyz is behind Cloudflare bot protection that rejects Node's default TLS fingerprint with a 403 HTML page.
  `src/http.ts` routes long.xyz and Privy calls through an undici agent with a Chrome-like cipher order, which passes.
  If long.xyz tightens this further, the fallback is to route those calls through a real Chromium via Playwright's request context.
- gmgn.ai is behind the same kind of Cloudflare protection, and `image: reuse` calls the endpoint its web app uses (`gmgn.ai/vas/api/v1/search_v3`) through that same agent.
  If that endpoint closes, the official `openapi.gmgn.ai` (`X-APIKEY`, key from gmgn.ai/ai) or DexScreener's open search (`api.dexscreener.com/latest/dex/search`, images for a minority of tokens) are the fallbacks.
- Ticker rule: 1 to 15 letters A-Z. Tickers are reserved on-chain for 24 hours after a launch.
- The token address always ends in `1e18`; long.xyz's backend mines the salt.
- All long.xyz constants (API URL, public API key, factory address, Privy app id) live in `src/long/constants.ts`.
