# elimeme

Tweet-triggered coin launcher for [long.xyz](https://app.long.xyz) on Robinhood Chain.
It watches the j7tracker live tweet feed and, when a tweet matches a rule, launches a coin paired with the right Robinhood stock token within seconds.

No browser automation is involved.
The bot calls the same three long.xyz backend endpoints the web app uses, then signs and broadcasts the prepared launch transaction with a dedicated hot wallet.

## How a launch works

1. j7tracker pushes a tweet over its socket feed.
2. The wallet's rules decide whether it fires and which pair (numeraire) to use.
3. For a reply or quote, the parent post's text and pictures are looked up so the coin can be about the exchange.
4. Claude proposes 3 or 4 complete candidates, each a ticker, a name and a logo scene, plus a visual keyword, and classifies the tweet image (animal? meme?).
   How the ticker word and the name are chosen, and whether Claude also picks the pair, are versions selected in the dashboard (`src/config/decisions.ts`).
5. The image follows the rule's `image` mode: a fresh gpt-image-1 picture of the launched candidate's scene, the tweet's own image, or the pre-generated picture for the rule's keyword.
6. The first candidate whose ticker is available on-chain launches, with its own name and scene; a reuse launch takes the candidate whose proven gmgn.ai coin lends the logo.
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
Posts from the other platforms j7tracker watches (Truth Social, Instagram, TikTok, YouTube, Binance Square, Telegram) come on the same event, or on `external_message`, as `type: "EXTERNAL"` items with a platform flag, the post's own link and `media { images, videos, thumbnails }`.
They are shown in the Feed but never match a rule.
The socket also says when a tracked account deletes a post (`tweet_deleted`), changes its profile or pinned post (`profile_update`, `profile_pinned_update`), or follows and unfollows someone (`following_update`, `unfollowing_update`), and patches a post already delivered (`tweet_update`, and `external_message` with a video or thumbnail update); the Feed shows those too.

The feed carries three kinds of account and nothing else: the main feed j7tracker tracks for everyone (about 1,500 accounts, mostly news outlets), the accounts this login tracks privately (each takes a slot, earned with deploys made through j7tracker or bought there), and "available" accounts other logins track privately, which anyone may add to their own feed for free.
A rule for an account outside those three never fires.

The bot keeps the feed in step with the rules on its own: at startup, after every change to the rules, and every half hour it asks j7tracker's account API (`J7_API_URL`, the same session token as the socket) which handles the rules name are on the feed, adds the ones the available pool offers, and tries a private slot for the rest.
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

## Rules

Rules belong to the hot wallet, not to a checkout.
They live in `~/.elimeme/accounts/<hot wallet address>/rules.yaml` (`ELIMEME_HOME` moves the directory), so every checkout and worktree that runs with the same key shares one rule set, and git never sees it.
Edit them in the dashboard's Rules view; the file is plain YAML and can be edited by hand too.
On first run the bot or the dashboard creates the file: from a `rules.yaml` left in the checkout if there is one (where rules lived before), otherwise from the committed starter set in `rules.example.yaml`.
`RULES_FILE` in `.env` points at a different file instead, which is what scratch dry-runs and tests use.

Two rule types:

- `account`: fires on every original tweet from `handle`, paired with `pair`.
- `keyword`: fires when the tweet text matches `pattern` (case-insensitive regex), optionally limited to `handles`.

`pair` is a symbol from `src/config/pairs.json` (NVDA, TSLA, AAPL, SPCX, ...) or a 0x address.
`keyword` is the visual theme for the pre-generated image.
Replies, retweets, and quotes are ignored unless a rule opts in.
`cooldownMinutes` prevents one account from launching repeatedly.

A keyword rule without `handles` fires on every account in the feed, which is mostly news outlets.
That produced a stream of dull "mention" coins, so the starter rules only watch the accounts themselves.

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

The bot re-reads the rules file within a second of a change, so edits apply without a restart; a file that does not load is reported and the previous rules stay in force.
The dashboard edits the file (see below), keeping its comments and one-line rules.

### Runtime settings

`STATE_DIR/settings.json` holds what the dashboard can change while the bot runs: the mode (`live`, `dry-run`, `paused`), which version decides the pair, the ticker and the name, a global image policy, and the tuning knobs that used to be `.env`-only (`REUSE_MIN_ATH_MCAP`, the image timeouts, the Claude and image model names).
The file is created from the `.env` values on first run; after that the file wins and the bot applies a change within a second.

- `mode: live` only sends when the process was started with `LIVE=true`, and only after it has taken the machine-wide wallet lock and passed its wallet and Privy checks. A bot started with `LIVE=false` shows the request as refused and keeps dry-running; nothing in a browser can arm it.
- `pairSource`, `tickerSource` and `nameSource` name a version from `src/config/decisions.ts`, each dated and never edited after release, so an earlier behaviour can be brought back from the Settings dialog ("How each coin is decided") and every launch record says which versions made it.
  `pairSource: namer` lets Claude pick the company the post is about from every available pair, with the rule's pair as fallback.
- `imageSource` overrides every rule's `image` mode. The default seed is `reuse` with `reuseMissPolicy: skip`: every coin borrows the logo of the best existing gmgn.ai coin named like one of the candidates or whose symbol is a free ticker's word, and when none qualifies the launch is skipped. Set it to `rules` to go back to per-rule modes.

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
`name-probe` only asks Claude for the coin idea, several times, so a naming version or a new account's pair can be tuned without spending launches.
It takes `--ticker`, `--name` and `--pair-source` to try a version other than the `.env` seeds, and `--show-prompt` prints the composed system prompt.
Once the dry runs look right, set `LIVE=true` and start `npm run dev`.
A live start whose checks fail (long.xyz behind a Cloudflare challenge, an RPC blip, a wallet below the minimum) comes up in dry-run with the reason on the Bot panel and retries the checks every minute, going live by itself once they pass.
Cloudflare in front of api.long.xyz rate-limits the IP and answers requests over the line with a challenge (a 403 with `cf-mitigated: challenge`).
Every call from a process goes through one pacer (`src/long/pacer.ts`, 3 requests a second) so the process never bursts; a challenge holds every long.xyz call in that process for 8 seconds, doubling on repeats, and the request is sent once more after the hold before the failure is reported.
The dashboard is the heavy caller: it refreshes each token's long.xyz figures on a schedule set by the token's age (every 30 seconds for the first six hours, then every 5 minutes, then every 30 minutes) and serves the last figures while a refresh runs; the Refresh button re-fetches everything.
A hold in force shows in the top bar and in the log of whichever process hit it.

## Dashboard

A local web page for the hot wallet: balance, creator-fee income, gas and API credits spent, net P&L, one card per launched token, and a Claim button that collects the token's creator fees.

Claims pay out in the launched coin plus its stock token, neither of which pays for the next launch.
The "Convert to ETH" button lists everything the wallet holds from launches and claims with a live quote each, and sells any of them (or all of them) for ETH, the coin that funds launches.
Quotes and calldata come from long.xyz's own router (`POST /swap-quote/best`, which picks the best of Relay, Rialto and 0x), the same path the app's Sell button uses, at 1% slippage.
Routers sometimes quote more than a thin Doppler pool really pays and then reject their own swap ("Return amount is not enough"); the dashboard simulates before sending and, on that revert, re-quotes at 2%, 3% and finally 5% slippage before giving up, recording the tolerance the sale went through with.
The dashboard sends the approval and the swap from the hot wallet one after another, waits for each receipt, records the gas under "Costs", and lists every sale with the ETH it actually received under "Conversions to ETH".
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

The dashboard fits the screen without scrolling the page: a top bar (wallet, refresh, Convert to ETH, and the info and gear buttons that open How a coin is made and Settings), four panels that scroll on their own (Feed, Bot, Summary, Launches), and a bottom bar that switches to the Rules editor, the Log, Credits, or the History of conversions and claims.
On a phone the bottom bar picks one panel at a time.
The Bot panel shows whether a bot is running on this state directory, which build it runs (commit, branch, worktree directory, a star for uncommitted changes) next to the dashboard's own, its mode, the feed connection, in-flight launches, the settings revision and rules file it has applied, its startup checks and its last error.
Every bot on the machine appears, whichever checkout it was started from, because each one writes a heartbeat to `~/.elimeme/instances/<pid>.json` once a second (`ELIMEME_HOME` moves the directory).
A machine-wide lock under the same home, `locks/wallet-<address>.lock`, is held by a bot only while it is effectively live, so two live bots can never share the hot wallet even from different worktrees and state directories; dry-run bots in scratch directories never contend.

- Start runs `src/index.ts` from the dashboard's own checkout as a detached process that outlives the dashboard, logging to `STATE_DIR/bot.log`. The panel reports a start that fails with the tail of that log.
- Stop writes a request the bot picks up at its next heartbeat; it finishes in-flight launches (90 s at most), flushes its state and exits. Signals are not used because on Windows they end the process without running anything. Kill is offered only when a stop has overrun or the heartbeat has gone stale.
- Restart (or "Restart from here", when the running bot came from another checkout) stops the current bot and starts one from this checkout.
- Settings edits `settings.json` with a revision check, so two dashboards cannot overwrite each other; the panel shows when the bot has applied the revision. Switching to live asks for confirmation and is refused outright when this dashboard's `.env` has `LIVE=false`.
- Rules (in the bottom bar) edits the wallet's rules rule by rule (or as raw YAML) and validates the result with the bot's own loader before writing; a stale copy is refused with a reload. Comments, blank lines and one-line rules survive. The order in the table is the priority. A rule whose account the running bot could not get onto the j7tracker feed is marked "not on j7tracker" with the server's reason; one whose account is on the feed but has not posted since the bot started carries a "not seen in feed" chip; hover it for what to do. The header names the wallet the rules belong to; hover it for the file.
- Log (in the bottom bar) tails `bot.log`; How a coin is made (the info button) explains the pipeline with the numbers in force.
- Every setting or rule field that spends API credits carries an "Anthropic credits" or "OpenAI credits" chip with the price of what it triggers, and the Settings dialog totals an estimated cost per launch (and per day at the caps) for the values in the form, before they are saved. Only two things cost credits: Claude's naming call on every launch (plus a vision call on meme-only rules and cached-mode tweets with a picture) and the image model whenever a picture is generated. gmgn.ai, long.xyz, IPFS and the RPC are free; gas is ETH. The figures come from the list prices and token assumptions in `src/config/pricing.ts`, dated in the UI; update that file when prices or models change. `npm run status` and the bot's startup log print the same estimate.
- The Feed panel is the dashboard's own: it opens a second socket to j7tracker with the same `J7_JWT` (the server delivers to both and drops neither), so the feed streams whether or not a bot is running, and keeps the last 500 items in `STATE_DIR/feed.json` so a restart shows them at once. The page follows one event stream (`GET /api/feed/events`, the whole snapshot first, then each change); `GET /api/feed` returns the snapshot. Every platform j7tracker carries is listed, each non-X row with its platform pill, pictures and a play badge for a video; a rule can only fire on X posts, but the rocket deploys from any of them, with the post's link as the coin's social link. Deletions strike the post through and add a row, and profile changes, pins, follows and unfollows get rows of their own with a card on hover. The bot's verdict on each X post it saw (rule, launched, skipped, failed) is merged in from its registry record. The header's search box narrows the list by text, name or handle; the filter button toggles platforms and kinds (replies, reposts, quotes, deleted posts, profile changes, follows) and lists hidden accounts; a row's menu pins, alerts on or hides its account. Alerts live in this browser only (the gear opens them, Export and Import move them): a sound or a spoken line ("Elon Musk posted") for listed accounts, for keywords (exact or contained, marked in the text), or for every post, each account and keyword with its own sound and row color, sounds drawn by the browser so nothing ships as a file; a pinned account's new posts stay in a strip at the top for a set number of seconds. Hovering a row previews the post the way X shows it: the author with the blue check and j7tracker's label for the account, whom it answers or quotes, the text and pictures, the quoted or answered post as a nested card with its own author, pictures and counts, the time, and the post's replies and likes. Under the author sits the account's join date and follower count the way gmgn's popover shows them. The feed itself carries the author's followers with every tweet, the parent post's counts (views included), and a join date for a few accounts; the post's own counts, the blue check and the nested post come from X's public embed endpoint, which the dashboard asks once per post (`GET /api/tweets/:id`) and keeps in `dashboard.json`. That endpoint has no follower counts, join dates, views or bookmarks, so the dashboard also asks FixTweet's public profile API (`api.fxtwitter.com/<handle>`) once a day per account for the followers and the join date, keeps the answer in `dashboard.json`, and lays it over every post by that author, the launch cards' trigger tweets included. j7tracker's own site takes the followers from the same feed field; gmgn's popover comes from gmgn's private backend.
- The rocket on a feed row opens Token Deploy: a coin launched by hand from that post, through the same uploads, long.xyz preparation and transaction as the bot's launches (`publishLaunch` in `src/long/launch.ts`). Name and symbol are typed (Auto derives the symbol from the name) and the symbol is checked against the factory as you type, with free suffixed forms offered when it is taken; Suggest asks the namer for three or four candidates (one Claude call, booked in the ledger under `dashboard`); "What the namer was asked" under the chips opens the exact system prompt and message that call was sent, with the model. The picture is the tweet's, the parent post's or the author's avatar, an upload, a pasted URL, one drawn by the image model, or one of the logos of proven gmgn.ai coins named like the coin (Find logos copies the best eight, each picture once). The Scene box shows what Generate will ask the image model to draw (the chosen candidate's scene, else the name) and can be edited first; a drawn picture keeps the full prompt it was made from, shown under the grid while it is selected. Enter deploys. With `LIVE=false` in the dashboard's environment it is a dry run: everything but the transaction. The record lives in `dashboard.json` (`GET /api/deploy`); a confirmed launch appears as a card through the chain scan, marked manual. Two limits cross process boundaries: a live bot on the same wallet signs with its own nonce view, so its launch in the same moment collides with this one (the dashboard refuses while the bot reports a launch in flight, on a one-second heartbeat), and long.xyz allows one launch preparation a minute per account, so a bot launch within the last minute fails the manual one with a readable message. The dashboard and the bot share `cache/privy.json`; each re-reads it before refreshing, so whichever rotated the session last is the one both use.
- Credits (in the bottom bar) shows what was actually spent, not an estimate.
  Every Claude and image-model call the bot makes is appended to `STATE_DIR/spend.jsonl` as it returns: what it was for (coin naming, the meme or animal check, a picture), the model, the billed tokens (cache reads and writes included), the cost at list prices, and the tweet, account and rule it was made for; when a launch settles, a line records whether it launched, was skipped or failed.
  The view totals today, 7 and 30 days and everything on record, charts the last 30 days by purpose, splits a chosen range by purpose and by account, and lists the recent calls with how each tweet ended.
  "Per live coin" is all credits in the range over the live launches in it; "Not launched" is what went on tweets that were skipped, failed or only dry-run.
  A call that errors or times out is listed but left out of the totals, since the API reports no usage for it.
  `dry-launch`, `name-probe` and `pregenerate` book their calls in the same ledger under their own name.
  Nothing before the ledger existed is known; the Claude Console's Usage and Cost pages have the full history and are the final word on the bill.

`npm run status` prints the same mode, image policy and build on the command line.

### Worktrees

Started from a linked git worktree (`git worktree add`, or a Claude Code worktree session), both ports shift by an offset derived from the worktree's directory name, so a dashboard there never collides with the one running from the main checkout and always comes back on the same port.
The startup log prints the URL and the worktree name.
The Vite dev server and its `/api` proxy follow the same rule, so `npm run dashboard:web` in a worktree pairs with that worktree's API without any flags.
Two worktrees can still draw the same offset (1 in 199); set `DASHBOARD_PORT` in that worktree's `.env` if it happens.
`.claude/launch.json` keeps the preview on 4780 and lets it fall back to a free port when 4780 is taken.

What the tiles mean:

- Net P&L: claimable fees + current value of tokens held from launches + ETH that sales paid out - costs. Claimed fees are not added again because they already sit in the wallet as holdings. Blank until an ETH price and the token prices are known.
- Claimable and claimed fees: the creator share of swap fees, per long.xyz's fee index, in USD.
- Holdings: launched tokens and paired stock tokens sitting in the wallet (fees are paid out in both), priced from long.xyz pool data.
- Costs: gas from the transaction receipts, converted with a CoinGecko ETH price that is cached for five minutes, plus the API credits in the spend ledger (hover the tile for the split and the date the ledger starts).

Each token card shows the ticker, logo, name and pair, the market snapshot from long.xyz, links to the trigger tweet, the long.xyz token page and the launch transaction, and the fee balances.
Hovering the tweet link previews the post itself, the same card as in the Feed block (author, blue check, the quoted or answered post, pictures, counts); the server fetches each trigger tweet once through X's public embed endpoint and keeps it in `dashboard.json`, fetching once more any post kept before the counts were.
The "Sort by" control above the grid orders the cards by launch time, ticker, name, pair, account, price, 24h change, market cap, 24h volume, claimable or claimed fees, holding value or launch gas, in either direction; the choice is remembered in the browser.
Claim sends `collectFees(poolId)` on the token's Doppler initializer from the hot wallet after a dry run confirms the payout; it pays out in the launched token plus the paired stock token.
long.xyz's fee index is asked to refresh a few seconds after the transaction confirms, so the card updates on its own.
Claims only work while the pool is in its locked phase; a migrated pool shows a readable error instead.

## Layout

```
src/config     env, rules loader and the wallet's rules file, pairs.json
src/feed       j7tracker socket client and payload normalizer
src/rules      rule matcher
src/brain      Claude naming and animal check, gpt-image-1 images, gmgn logo reuse
src/long       long.xyz API, Privy session, factory reads, launch orchestrator, chain
src/guard      cooldowns, optional global caps
src/store      persisted state (seen tweets, launches, cooldowns) and the API-credit ledger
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
