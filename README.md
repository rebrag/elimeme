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
   The same call judges the idea: it scores the ticker from 1 to 10 for how funny it is with zero context, and below 7 the launch stops right here (see "The funny judgement" below).
5. The image follows the rule's `image` mode: a fresh gpt-image-1 picture for this tweet, the tweet's own image, or the pre-generated picture for the rule's keyword.
6. The first available ticker is picked on-chain.
7. Image and metadata are uploaded to IPFS through long.xyz, then long.xyz prepares the launch calldata.
8. In dry-run mode the payload is logged. In live mode the transaction is sent and confirmed.

## Accounts you need

| What                                   | Where                                                | Why                                                                                                   |
| -------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Anthropic API key                      | console.anthropic.com                                | Coin naming with the funny judgement, and the picture check (two short Claude calls per launch)       |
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

The feed carries three kinds of account and nothing else: the main feed j7tracker tracks for everyone (about 1,500 accounts, mostly news outlets), the accounts this login tracks privately (each takes a slot, earned with deploys made through j7tracker or bought there), and "available" accounts other logins track privately, which anyone may add to their own feed for free.
A rule for an account outside those three never fires.

The bot keeps the feed in step with the rules on its own: at startup, after every change to `rules.yaml`, and every half hour it asks j7tracker's account API (`J7_API_URL`, the same session token as the socket) which handles the rules name are on the feed, adds the ones the available pool offers, and tries a private slot for the rest.
What the server refuses is logged and shown on the Rules view as "not on j7tracker" with the server's reason, most often that the login has no private slot.
The Rules view in the dashboard marks such rules "not seen in feed" while a bot is running and connected: the bot reports every author the feed has delivered since it started, backlog included, and a rule none of whose handles is among them cannot fire.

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

## The funny judgement

The namer is also the judge.
Its prompt (`src/brain/claude.ts`) says the joke must be about the paired company, not the tweet, and gives the joke shapes that have sold: the logo or name that looks rude, an animal spliced into a product name, the tweet's subject used raw when it is funny on its own, a second meme layered on a working pun, the CEO's persona.
It reads the tweet, the parent post for a reply or quote, the pair, and a dossier on the company from `src/config/dossiers.ts` (logo, products, CEO, running jokes); add a dossier there for every pair a rule uses, because that is where the puns come from.
The call returns the idea with a score from 1 to 10 for how funny the ticker is with zero context, calibrated against past coins (BUTTHOLE on Anthropic 9, DEPLOY 2).
Below `LAUNCH_SCORE_MIN` (7, in `src/config/judge.ts`) the launcher throws `LaunchRefused` before any picture is made, any ticker checked or anything uploaded, so a refusal spends the naming call and nothing else, and counts toward no cooldown or cap.
Refused ideas are kept in `state.json` under `refusals` (the last 300) with the ticker, name, alternates, the joke or the reason it fell short, the logo scene, the model and the mode, and the dashboard's Launches panel lists them under "Not funny enough" so the scoring can be reviewed; launched coins carry their score on the card too.
`npm run name-probe` prints the verdict for one tweet without launching anything.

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
- `minScore: N` is the funny score (1 to 10) an idea needs before the rule launches it; 7 when unset. `minScore: 0` switches the judge off for the rule: every match launches and the score is only recorded, which is what an author whose audience buys on the name needs.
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

The bot re-reads `rules.yaml` within a second of a change, so edits apply without a restart; a file that does not load is reported and the previous rules stay in force.
The dashboard edits the file too (see below), keeping its comments and one-line rules.

### Runtime settings

`STATE_DIR/settings.json` holds what the dashboard can change while the bot runs: the mode (`live`, `dry-run`, `paused`), a global image policy, and the tuning knobs that used to be `.env`-only (`REUSE_MIN_ATH_MCAP`, the image timeouts, the Claude and image model names).
The file is created from the `.env` values on first run; after that the file wins and the bot applies a change within a second.

- `mode: live` only sends when the process was started with `LIVE=true`, and only after it has taken the machine-wide wallet lock and passed its wallet and Privy checks. A bot started with `LIVE=false` shows the request as refused and keeps dry-running; nothing in a browser can arm it.
- `imageSource` overrides every rule's `image` mode. The default seed is `reuse` with `reuseMissPolicy: skip`: every coin borrows the logo of the best existing gmgn.ai coin with the same name, and when none qualifies the launch is skipped. Set it to `rules` to go back to per-rule modes.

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
A live start whose checks fail (long.xyz behind a Cloudflare challenge, an RPC blip, a wallet below the minimum) comes up in dry-run with the reason on the Bot panel and retries the checks every minute, going live by itself once they pass.
Cloudflare in front of api.long.xyz rate-limits the IP and answers requests over the line with a challenge (a 403 with `cf-mitigated: challenge`).
Every call from a process goes through one pacer (`src/long/pacer.ts`, 3 requests a second) so the process never bursts; a challenge holds every long.xyz call in that process for 8 seconds, doubling on repeats, and the request is sent once more after the hold before the failure is reported.
The dashboard is the heavy caller: it refreshes each token's long.xyz figures on a schedule set by the token's age (every 30 seconds for the first six hours, then every 5 minutes, then every 30 minutes) and serves the last figures while a refresh runs; the Refresh button re-fetches everything.
A hold in force shows in the top bar and in the log of whichever process hit it.

## Dashboard

A local web page for the hot wallet: balance, creator-fee income, gas spent, net P&L, one card per launched token, and a Claim button that collects the token's creator fees.
The Launches panel's header switches between the launched coins and "Not funny enough", the ideas the judge refused, each with its score, the judge's reason, the alternates, the logo it would have drawn, the tweet, and what the naming call cost.

Claims pay out in the launched coin plus its stock token, neither of which pays for the next launch.
The "Convert to ETH" button lists everything the wallet holds from launches and claims with a live quote each, and sells any of them (or all of them) for ETH, the coin that funds launches.
Quotes and calldata come from long.xyz's own router (`POST /swap-quote/best`, which picks the best of Relay, Rialto and 0x), the same path the app's Sell button uses, at 1% slippage.
Routers sometimes quote more than a thin Doppler pool really pays and then reject their own swap ("Return amount is not enough"); the dashboard simulates before sending and, on that revert, re-quotes at 2%, 3% and finally 5% slippage before giving up, recording the tolerance the sale went through with.
The dashboard sends the approval and the swap from the hot wallet one after another, waits for each receipt, records the gas under "Gas spent", and lists every sale with the ETH it actually received under "Conversions to ETH".
Only tokens from the bot's own launches (coins and their pairs) can be sold this way.

```bash
npm run dashboard        # build the UI, then serve it at http://127.0.0.1:4780
npm run dashboard:api    # API only; pair with the next line while working on the UI
npm run dashboard:web    # Vite dev server with hot reload at http://127.0.0.1:5173, proxying /api to :4780
```

The server reads the same `.env` as the bot (it needs the hot wallet key, the RPC URL and `STATE_DIR`), binds 127.0.0.1 only, and never sends the key to the browser.
It only reads the bot's `state.json`; its own data (claim history, cached gas receipts, the last ETH price) lives in `STATE_DIR/dashboard.json`, so it can run next to a live bot.
`DASHBOARD_PORT` and `DASHBOARD_WEB_PORT` change the ports; a `PORT` set by a launcher (the Claude Code preview does this when it has to pick a free port) wins over both.

### The bot, from the dashboard

The dashboard fits the screen without scrolling the page: a top bar (wallet, refresh, Convert to ETH, and the info and gear buttons that open How a coin is made and Settings), three panels that scroll on their own (Bot, Summary, Launches), and a bottom bar that switches to the Rules editor, the Log, or the History of conversions and claims.
On a phone the bottom bar picks one panel at a time.
The Bot panel shows whether a bot is running on this state directory, which build it runs (commit, branch, worktree directory, a star for uncommitted changes) next to the dashboard's own, its mode, the feed connection, in-flight launches, the settings revision and rules file it has applied, its startup checks and its last error.
Every bot on the machine appears, whichever checkout it was started from, because each one writes a heartbeat to `~/.elimeme/instances/<pid>.json` once a second (`ELIMEME_HOME` moves the directory).
A machine-wide lock under the same home, `locks/wallet-<address>.lock`, is held by a bot only while it is effectively live, so two live bots can never share the hot wallet even from different worktrees and state directories; dry-run bots in scratch directories never contend.

- Start runs `src/index.ts` from the dashboard's own checkout as a detached process that outlives the dashboard, logging to `STATE_DIR/bot.log`. The panel reports a start that fails with the tail of that log.
- Stop writes a request the bot picks up at its next heartbeat; it finishes in-flight launches (90 s at most), flushes its state and exits. Signals are not used because on Windows they end the process without running anything. Kill is offered only when a stop has overrun or the heartbeat has gone stale.
- Restart (or "Restart from here", when the running bot came from another checkout) stops the current bot and starts one from this checkout.
- Settings edits `settings.json` with a revision check, so two dashboards cannot overwrite each other; the panel shows when the bot has applied the revision. Switching to live asks for confirmation and is refused outright when this dashboard's `.env` has `LIVE=false`.
- Rules (in the bottom bar) edits `rules.yaml` rule by rule (or as raw YAML) and validates the result with the bot's own loader before writing; a stale copy is refused with a reload. Comments, blank lines and one-line rules survive. The order in the table is the priority. A rule whose account the running bot could not get onto the j7tracker feed is marked "not on j7tracker" with the server's reason; one whose account is on the feed but has not posted since the bot started is marked "not seen in feed". A rule whose account the running bot has not seen on the feed since it started carries a "not seen in feed" chip; hover it for what to do.
- Log (in the bottom bar) tails `bot.log`; How a coin is made (the info button) explains the pipeline with the numbers in force.
- Every setting or rule field that spends API credits carries an "Anthropic credits" or "OpenAI credits" chip with the price of what it triggers, and the Settings dialog totals an estimated cost per launch (and per day at the caps) for the values in the form, before they are saved. Only two things cost credits: Claude's naming call on every judged tweet, launched or refused (the funny judgement is part of that call, so it costs nothing extra; plus a vision call on meme-only rules and cached-mode tweets with a picture) and the image model whenever a picture is generated. The Settings dialog and the Bot panel show the cost of a refusal, and the "Not funny enough" view totals what judging its ideas cost. gmgn.ai, long.xyz, IPFS and the RPC are free; gas is ETH. The figures come from the list prices and token assumptions in `src/config/pricing.ts`, dated in the UI; update that file when prices or models change. `npm run status` and the bot's startup log print the same estimate.

`npm run status` prints the same mode, image policy and build on the command line.

### Worktrees

Started from a linked git worktree (`git worktree add`, or a Claude Code worktree session), both ports shift by an offset derived from the worktree's directory name, so a dashboard there never collides with the one running from the main checkout and always comes back on the same port.
The startup log prints the URL and the worktree name.
The Vite dev server and its `/api` proxy follow the same rule, so `npm run dashboard:web` in a worktree pairs with that worktree's API without any flags.
Two worktrees can still draw the same offset (1 in 199); set `DASHBOARD_PORT` in that worktree's `.env` if it happens.
`.claude/launch.json` keeps the preview on 4780 and lets it fall back to a free port when 4780 is taken.

What the tiles mean:

- Net P&L: claimable fees + current value of tokens held from launches - gas paid for launches and claims. Claimed fees are not added again because they already sit in the wallet as holdings. Blank until an ETH price and the token prices are known.
- Claimable and claimed fees: the creator share of swap fees, per long.xyz's fee index, in USD.
- Holdings: launched tokens and paired stock tokens sitting in the wallet (fees are paid out in both), priced from long.xyz pool data.
- Gas spent: from the transaction receipts, converted with a CoinGecko ETH price that is cached for five minutes.

Each token card shows the ticker, logo, name and pair, the market snapshot from long.xyz, links to the trigger tweet, the long.xyz token page and the launch transaction, and the fee balances.
Hovering the tweet link previews the post itself (author, text, first picture); the server fetches each trigger tweet once through X's public embed endpoint and keeps it in `dashboard.json`.
The "Sort by" control above the grid orders the cards by launch time, ticker, name, pair, account, price, 24h change, market cap, 24h volume, claimable or claimed fees, holding value or launch gas, in either direction; the choice is remembered in the browser.
Claim sends `collectFees(poolId)` on the token's Doppler initializer from the hot wallet after a dry run confirms the payout; it pays out in the launched token plus the paired stock token.
long.xyz's fee index is asked to refresh a few seconds after the transaction confirms, so the card updates on its own.
Claims only work while the pool is in its locked phase; a migrated pool shows a readable error instead.

## Layout

```
src/config     env, rules.yaml loader, pairs.json
src/feed       j7tracker socket client and payload normalizer
src/rules      rule matcher
src/brain      Claude naming and animal check, gpt-image-1 images, gmgn logo reuse
src/long       long.xyz API, Privy session, factory reads, launch orchestrator, chain
src/guard      cooldowns, optional global caps
src/store      persisted state (seen tweets, launches, cooldowns)
src/runtime    what a running bot publishes and obeys: instance registry, heartbeat, control file, wallet lock, file watcher
src/dashboard  local dashboard API: portfolio aggregation, P&L math, fee claims, swaps, bot control, rules editing, its own store
web            React dashboard (Vite); built into web/dist and served by the dashboard API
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
