# BL'27 Predict

**A fully on-chain, pari-mutuel prediction market for the 2026/27 French Ligue 1 *and* German Bundesliga — settled by AI consensus on [GenLayer](https://genlayer.com) Bradbury testnet, with no oracle, no backend resolver, and no admin keys touching the money.**

Two leagues, one market, one codebase.

---

## What it does

- Anyone with test GEN can stake on the outcome of any deployed Ligue 1 or Bundesliga fixture — **home win, draw, or away win** — with a 2 GEN minimum.
- Every match is its own **Intelligent Contract** holding three pools (home / draw / away). Your stake goes into the pool for your pick.
- After kickoff, the contract **reads the full-time score straight off the web** — from BBC Sport and ESPN — and resolves itself through validator consensus. Winners split the entire pot pro-rata. No rake, no house edge.
- Separately, GenLayer's validators publish their **own pre-match prediction** ("the AI Call") for each fixture, stored on-chain, shown next to the crowd's pools so you can see where the machine and the market disagree.
- Live **Ligue 1 and Bundesliga tables** side by side, plus a **leaderboard** of the sharpest predictors — with a per-league split so you can see who's sharp where.

Everything the money touches lives on-chain. Supabase is only a fast read-mirror so the UI loads instantly — it is never the source of truth.

The core belief behind the project: **a prediction market shouldn't need a trusted oracle.** GenLayer lets the contract itself read the web and reach consensus on what happened. That's the whole thing.

---

## How it works under the hood

### 1. The contract reads the web itself — from two independent sources

In `prediction_market.py`, resolution renders the live scoreboard *inside* the contract execution, from **two independent sources**: BBC Sport (primary) and ESPN (secondary). These are the only two sources, for resolution and for postponement alike.

```python
primary   = gl.nondet.web.render(self.resolution_url,   mode="text")  # BBC
secondary = gl.nondet.web.render(self.resolution_url_2, mode="text")  # ESPN
```

There is no oracle service, no off-chain job pushing scores in, no trusted signer. The web pages **are** the source of truth, fetched by the validators at the moment of resolution. The prompt bases the result on the primary, uses the secondary as a cross-check, and returns "not resolved" (leaving the match open) if the two clearly disagree — so a single bad read can't settle a market.

### 2. Two leagues on one date page — how the contract keeps them straight

A BBC or ESPN date page lists **every** competition played that day. With two leagues in one app that's a real hazard, so each market is built knowing exactly what it is:

- The constructor takes a **`league`** code (`"FL1"` or `"BL1"`), stored immutably and validated at deploy time — an unknown code reverts rather than silently producing a prompt for the wrong competition.
- The resolution prompt **names the competition** ("You are settling a German Bundesliga match") and tells the model to ignore identically-named clubs in cups, lower divisions, women's and youth competitions, or other countries.
- Each league carries its own **club-name alias table** in the prompt, plus an explicit disambiguation block for the traps that actually bite:
  - **Ligue 1** — "Paris FC" and "Paris Saint-Germain" are different clubs, so a bare "Paris" is never assumed to mean PSG; "Le Havre" ≠ "Le Mans"; "Lens" ≠ "Lille".
  - **Bundesliga** — "Union Berlin" and "Hertha BSC" are different Berlin clubs; "Borussia Dortmund" and "Borussia M'gladbach" are different Borussias; umlaut-stripped spellings (Köln/Koln, München/Munchen) are the same club.

### 3. AI consensus turns a messy web page into a settled result

The score is extracted by an LLM, and the result only finalizes if the validators independently agree on the same structured answer:

```python
result_json = gl.eq_principle.strict_eq(get_match_result)
```

A final score is an objective fact, so resolution uses **strict equivalence** — every validator must arrive at the identical `{score, winner}` JSON or nothing is written. If the match hasn't finished, `winner` comes back `-1` and the contract simply stays open to retry later.

### 4. The AI Call — validators forecasting, not just reporting

`ai_predictor.py` is a separate, single contract serving **both leagues** for the whole season. Before a match, it asks the network for a *prediction*, using the **non-comparative** equivalence principle:

```python
raw = gl.eq_principle.prompt_non_comparative(
    gather_evidence,           # returns the input the LLM reasons over
    task="...",                # "predict this fixture's outcome"
    criteria="...",            # "is this a defensible home/draw/away call?"
)
```

The leader validator produces a pick + confidence + one-line reason; the other validators judge whether that answer is defensible against fixed criteria, rather than each re-running the whole forecast. This is deliberately lighter on Bradbury's small validator set, and "is this call reasonable?" is the right question to reach consensus on for a subjective judgement. The pick is parsed and normalized deterministically after consensus so a stray capital letter or code fence can't revert a good prediction.

The `league` argument selects which BBC table the validators read as evidence — the Ligue 1 table for a French fixture, the Bundesliga table for a German one.

> **The two equivalence principles:** resolution uses `strict_eq` (there is one correct score); the AI Call uses `prompt_non_comparative` (a prediction is a judgement).

### What this replaces

| Traditional approach | This project |
|---|---|
| Chainlink or a paid feed for sports scores | Free, read directly from the web (BBC + ESPN) |
| A backend service pushing results on-chain | No backend — the contract resolves itself |
| An admin clicking "resolve" | Fully autonomous, driven by cron |
| A single trusted oracle | Multiple validators reaching consensus |

---

## Betting integrity & security

Two design constraints keep the market honest, both enforced **on-chain** with no privileged key:

**Fixture-specific betting deadline (irreversible close).** The constructor takes `kickoff_ts` (Unix epoch seconds, immutable). `submit_prediction()` reverts at or after it — checked against the consensus transaction time (`gl.message_raw["datetime"]`), so no stake can be placed once the match kicks off, and therefore never once the result is known.

**Postponements are verified, not asserted.** `mark_postponed()` is permissionless (like `resolve()`), callable only while a market is `open` and only after kickoff + a 3-hour grace window. It re-renders BBC + ESPN and classifies **each source independently** — `postponed` / `finished` / `unknown` (or `unavailable`) — under `strict_eq`, then enforces the policy on-chain:

- A `finished` result on **either** source reverts (this also rejects a conflict where one source says postponed and the other shows a score) — a decided match can never be turned into a refund.
- The primary (authoritative) source must itself say postponed, and the secondary must agree.
- If the secondary is unavailable, it falls back to **primary-only, but only when the primary is explicit** (contains an explicit postponed / called-off / cancelled / suspended / abandoned wording).
- A suspended / abandoned fixture with no full-time score is treated as postponed; anything ambiguous or conflicting stays `open`.

Because there is no admin key that controls funds, the only reachable outcomes are a normal pari-mutuel settlement or a universal 1:1 refund.

**The mirror can never open refunds.** The `live-scores` cron writes `postponed_pending` when football-data.org flags a fixture as called off. That is an *off-chain hint only*. Refunds become claimable exclusively when the **contract itself** reports `refunding`, after a verified `mark_postponed()`. Every client re-reads `get_match_info()` before enabling a Claim or Refund button.

---

## Architecture

```
                 ┌────────────────────────────────────────────────┐
                 │  Frontend (vanilla) + web/ (Next.js)            │
                 │  reads mirror ▼        writes via wallet ▼      │
                 └──────────┬──────────────────────┬──────────────┘
                            │                      │
                   Supabase (read-mirror)     GenLayer Bradbury
                            ▲                  ┌──────────────────┐
                            │                  │ per-match market  │
                            │                  │ contracts (FL1+BL1)│
        ┌───────────────────┴───────────┐      │ 1 AI predictor    │
        │  Cron (bl27-predict-cron)      │─wr──▶└──────────────────┘
        │  /api/resolve-matches  ~10m    │             ▲
        │  /api/predict-matches  ~30m    │─────────────┘
        │  /api/standings         ~3h    │──▶ BBC Sport (both league tables)
        │  /api/live-scores       ~5m    │──▶ football-data.org (FL1 + BL1)
        └────────────────────────────────┘
```

**Trust flow:** the contracts are the source of truth. Cron writes to the contracts and mirrors public state into Supabase. The frontend reads Supabase for speed and reads the contracts directly for pools and status; it only ever writes through the user's own wallet, and even those mirror writes are re-verified against the chain server-side, so nobody can forge leaderboard rows.

---

## Repository layout

```
BL'27 Predict/
├── prediction_market.py      # per-match Intelligent Contract (pari-mutuel + BBC/ESPN resolution)
├── ai_predictor.py           # single AI Call contract, both leagues
├── deploy.js                 # deploys market contracts (--league / --matchday / --limit, resumable)
├── deploy-ai.js              # deploys the AI predictor (one-time)
├── generate_fixtures.py      # pulls FL1 + BL1 fixtures from football-data.org → fixtures.json
├── fixtures.json             # GENERATED — ships empty; run the generator
├── fixtures.example.json     # the shape fixtures.json takes
├── teams.json                # GENERATED — every club with its football-data id + crest
├── schema.sql                # complete Supabase schema + RLS (single paste)
├── match-ids.js              # repair external_match_id / kickoff_ts (league-scoped matching)
├── live-scores.js            # local twin of the live-scores cron (--watch)
├── test-ai.js · check-ai.js · status-ai.js    # AI Call smoke tests / pollers
├── frontend/                 # canonical app — vanilla HTML/CSS/JS, no build step
│   ├── index.html
│   ├── app.js                # router, match list, match detail, My Picks, Leaderboard, Tables
│   ├── lib/                  # config, wallet (EIP-6963), contract (genlayer-js), supabase, crests
│   └── style.css             # emerald-on-slate theme, light + dark, dual-league accents
├── web/                      # secondary Next.js + RainbowKit build of the same app
├── cron/
│   ├── api/resolve-matches.js · predict-matches.js · standings.js · live-scores.js
│   ├── api/mark-postponed.js · mirror-prediction.js · set-username.js
│   ├── lib/teams.js          # shared club registry (crest ids, aliases, league scoping)
│   └── vercel.json
└── tests/                    # direct-mode contract tests — every case, both leagues
```

---

## The market contract (`prediction_market.py`)

One deployed instance per fixture. Immutable — team names, date, kickoff time, league and the two source URLs are set in the constructor and never change.

```python
PredictionMarket(team1, team2, game_date, kickoff_ts,
                 resolution_url, resolution_url_2, league, match_id)
```

`resolution_url` / `resolution_url_2` may be passed as `""`, in which case the constructor derives the canonical BBC and ESPN pages for `game_date` — so a hand-deployed market lands on exactly the same two sources as a scripted one.

```python
submit_prediction(pick)   # payable; min 2 GEN; {home,draw,away}; one per wallet; reverts at/after kickoff
resolve()                 # reads BBC + ESPN, reaches consensus, settles the pools
claim()                   # winning predictor pulls their pari-mutuel share (last claimer sweeps the rounding dust)
refund()                  # reclaim stake when a match goes to the refund path
mark_postponed()          # permissionless + source-verified; opens refunds only if the sources confirm
```

**Payout:** `payout = your_stake × (total_pool / winning_pool)`. No cut is taken; the winning side splits the entire pot in proportion to stake. Integer-division dust is swept to the final claimant so nothing is ever locked.

**Read views** (used by the UI): `get_match_info()` (includes `league` and `match_id`), `get_sources()`, `get_pools()`, `get_my_prediction(user)`, `expected_payout(user)`, `get_contract_balance()`.

**Refund edge cases** — either routes everyone to `refund()` so nothing is ever stuck: nobody picked the winning outcome (winning pool = 0), or everybody did (winning pool = whole pot).

---

## The AI Call contract (`ai_predictor.py`)

A single contract for the entire season across **both** leagues, keyed by the same `match_id` the markets use so the two line up in the UI.

```python
predict(match_id, home, away, date, league)   # admin/cron only, idempotent per fixture
reset(match_id)                                # admin: clear a prediction to re-run it
set_source(url, league)                        # admin: change one league's evidence source
get_prediction(match_id) / has_prediction(match_id) / get_source(league) / get_sources()
```

It holds no funds and never pays out — its blast radius is zero. Evidence sources default to:

| League | Standings page |
|---|---|
| `FL1` | `https://www.bbc.com/sport/football/french-ligue-one/table` |
| `BL1` | `https://www.bbc.com/sport/football/german-bundesliga/table` |

---

## Deployed markets — the public register

Every match's on-chain contract address is committed to [`deploy_checkpoint.json`](./deploy_checkpoint.json) — one JSON object mapping `match_id → contract_address` for every deployed market. It's the public register of what's live: paste any address into the [Bradbury explorer](https://explorer-bradbury.genlayer.com) to read `get_match_info()` / `get_pools()` directly on-chain. Fixtures whose kickoff has already passed are not deployed (betting would be closed), so the checkpoint grows as the season rolls forward.

---

## Data & the cron backend

Bradbury reads only reflect **finalized** state, which can lag minutes to hours, so a small cron layer keeps the mirror fresh and drives the autonomous behaviour. The scheduled endpoints require an `Authorization: Bearer <CRON_SECRET>` header:

| Endpoint | Cadence | What it does |
|---|---|---|
| `/api/resolve-matches` | ~10 min | Submits `resolve()` for finished matches; polls consensus on later ticks; retries stuck ones |
| `/api/predict-matches` | ~30 min | Fires `predict()` on the AI contract ~1 day before kickoff; mirrors stored picks |
| `/api/standings` | ~3 hours | Scrapes the **BBC Sport** Ligue 1 **and** Bundesliga tables → `standings` |
| `/api/live-scores` | ~5 min | Pulls live scores for both competitions from football-data.org, mirrors + broadcasts via Ably |
| `/api/mark-postponed` | on demand | Verified postponement → refunds, only if the contract confirms |
| `/api/mirror-prediction` | public | Chain-verified prediction mirror (no forged rows) |
| `/api/set-username` | public | Signature-verified username claim |

**Fair scheduling across two leagues.** `resolve-matches` and `predict-matches` interleave their candidate queues by league, so a heavy Bundesliga Saturday can't consume the whole per-tick gas budget and leave Ligue 1 fixtures unresolved. Both report `by_league` counters in their JSON response.

**On standings:** football-data.org's free tier serves *stale prior-season* standings until a new season actually kicks off, so `standings.js` scrapes BBC Sport directly (the same publisher the contracts resolve against). Each league is scraped and replaced **independently**, so a markup change on one page never wipes the other's table. Crests are mapped onto the football-data CDN so badges match the rest of the app.

**Supabase** holds `matches`, `pools`, `users`, `predictions`, `resolutions_log`, `standings`, and `ai_predictions`. `matches`, `standings` and `ai_predictions` are league-aware; `standings` is keyed `(league, team_id)`. RLS allows public reads; all writes go through service-key-only endpoints that verify against the chain. `schema.sql` sets it all up in one paste and is safe to re-run.

---

## Frontend & wallet

The canonical frontend (`frontend/`) is deliberately plain: vanilla HTML/CSS/JS, no framework, no build step. Hash router, five views — **Matches**, **Match detail** (pools + the AI Call panel), **Tables**, **My Picks**, **Leaderboard** — with light and dark modes.

**Showing two leagues clearly** is the main UI addition over a single-league build:

- Every list view has a **League filter** (Both / Ligue 1 / Bundesliga) beside the status filter (Today / Upcoming / Live / Finished / All). The choice persists in `localStorage`.
- Each league has its own accent — **azure for Ligue 1, amber for the Bundesliga** — used for a badge on every card, a coloured rail down the card's left edge, the active filter tab, and the standings panel heading.
- The match list **groups by calendar day** when more than one day is in view, so a mixed Saturday reads as one block instead of alternating badges.
- **Tables** renders both league tables **side by side** in a responsive grid, collapsing to one column under 1120px; each table scrolls inside its own container so the page body never scrolls sideways.
- The leaderboard carries **L1** and **BL** columns so you can see who is sharp in which competition.

**Wallet connection** is the part most worth explaining, because it's a common GenLayer footgun:

- Connection uses an **EIP-6963 wallet chooser** — every installed extension (MetaMask, OKX, Phantom, Rabby, …) announces itself and the user explicitly picks one, instead of the app guessing at `window.ethereum`.
- Before any signed transaction, the app **forces the wallet onto Bradbury (chain 4221)** — trying `wallet_switchEthereumChain`, adding the network on 4902 / -32603, then re-reading `eth_chainId` to *verify* rather than trusting the promise.
- The chosen provider is passed to genlayer-js as a **top-level `provider`** on `createClient`. genlayer-js builds its own transport and ignores a viem-style `transport` key — passing it the wrong way makes it silently fall back to `window.ethereum`, which is what causes both the "wrong wallet" bug and a chain-mismatch error at signing.

`web/` is a secondary Next.js + RainbowKit build of the same app. Both talk to the identical contracts and Supabase project, and share one stylesheet (`web/src/app/globals.css` is a copy of `frontend/style.css`) so the two look the same.

---

## Club name mapping

Ligue 1 and Bundesliga clubs appear under different names on every source — BBC prints short anglicised labels ("Marseille", "Bayern Munich", "Borussia M'gladbach"), ESPN and football-data.org prefer official or localised forms ("Olympique de Marseille", "FC Bayern München"). Three layers keep them aligned:

| Layer | File | Job |
|---|---|---|
| Fixture generation | `generate_fixtures.py` (`BBC_NAME_FL1` / `BBC_NAME_BL1`) | Normalizes football-data names → the label BBC prints, which is what `fixtures.json` and the contracts store. Lookup is accent- and case-insensitive, so `Köln` / `Koln` / `KOLN` collide deliberately. |
| On-chain resolution | `prediction_market.py` (`_FL1_ALIASES` / `_BL1_ALIASES`) | Gives the LLM the alias table plus the explicit disambiguation traps, so it matches by club identity rather than spelling. |
| Crests & standings | `cron/lib/teams.js`, `frontend/lib/crests.data.js`, `web/src/lib/crests.ts` | Maps every club to its football-data crest id. Lookups are **league-scoped**, so a shared surname can never pull a badge across borders. |

Two clubs in the 2026/27 seasons — **Le Mans** (Ligue 1) and **Elversberg** (Bundesliga) — aren't in the hand-curated crest registry and render a monogram badge instead. To close that (and any future promotion) authoritatively from live API data:

```bash
python generate_fixtures.py --write-crests
```

That rewrites the crest registry in both `frontend/lib/crests.data.js` and `cron/lib/teams.js` from football-data.org's own team payloads, replacing only the data block and leaving the lookup helpers untouched.

---

## Setup & deploy

### 0. Prerequisites

- Node 18+, Python 3.10+
- A free [football-data.org](https://www.football-data.org/) API key
- A [Supabase](https://supabase.com) project
- A funded Bradbury wallet ([faucet](https://testnet-faucet.genlayer.foundation))

### 1. Install

```bash
npm install
```

### 2. Configure

```bash
cp .env.example .env
```

Fill in:

```
PRIVATE_KEY              # deploy + resolve + predict wallet (must be the AI contract admin)
AI_PREDICTOR_ADDRESS     # filled in after step 6
SUPABASE_URL             # Supabase project URL
SUPABASE_SERVICE_KEY     # sb_secret_… — backend/cron only, bypasses RLS
FOOTBALL_DATA_API_KEY    # fixtures + live scores
ABLY_API_KEY             # real-time score broadcast (optional)
CRON_SECRET              # bearer token the cron endpoints require
```

### 3. Set up Supabase

Paste `schema.sql` into the Supabase SQL editor and run it once. It is idempotent, and forward-migrates an existing single-league database by adding the `league` columns in place.

### 4. Generate the fixtures

```bash
python generate_fixtures.py                    # matchdays 1-10, both leagues
python generate_fixtures.py --all              # the full 34-matchday season
python generate_fixtures.py --matchdays 1-5    # a range
python generate_fixtures.py --league FL1       # one league only
python generate_fixtures.py --dry              # print, don't write
python generate_fixtures.py --write-crests     # also refresh the crest registry
```

This writes `fixtures.json` (`match_id` like `fl1_2027_md01_03` / `bl1_2027_md01_09`) and `teams.json`. It refuses to write if any kickoff falls outside the 2026/27 window, if ids collide, or if a team name comes back empty — better no fixtures than mis-dated markets.

### 5. Deploy the market contracts

```bash
node deploy.js --league FL1 --matchday 1   # start small
node deploy.js --limit 10                  # pace a large run
node deploy.js                             # everything remaining
```

Resumable: `deploy_checkpoint.json` records each address the moment it's deployed (before the Supabase mirror), so a re-run never duplicates a contract. Fixtures whose kickoff has already passed are skipped.

### 6. Deploy the AI Call contract

```bash
node deploy-ai.js
```

Copy the printed address into `.env` as `AI_PREDICTOR_ADDRESS`, and into `frontend/lib/config.js` / `web/src/lib/config.ts`.

### 7. Point the frontend at your Supabase project

Edit `frontend/lib/config.js` (and `web/src/lib/config.ts` if you use the Next.js build):

```js
export const SUPABASE_URL = 'https://YOUR_PROJECT_REF.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_…';   // safe in the browser
export const MIRROR_API_BASE = 'https://YOUR-CRON-DEPLOY.vercel.app';
```

### 8. Run the frontend

```bash
cd frontend && python -m http.server 8080     # no build step
```

Or the Next.js build:

```bash
cd web && npm install && npm run dev
```

### 9. Deploy the cron endpoints

```bash
cd cron && vercel --prod
```

Then add the env vars in the Vercel dashboard (see `cron/README.md`) and point an external scheduler at the four endpoints with the `Authorization: Bearer <CRON_SECRET>` header. Vercel's Hobby plan only runs crons once a day, which is too slow for a match day — `cron/README.md` has the recommended cadences.

### 10. Deploy the frontends

```bash
cd frontend && vercel --prod
cd web && vercel --prod        # optional
```

---

## Tests

Direct-mode contract tests live in `tests/`. Every case runs **twice — once per league** — against a representative fixture with the real 8-argument constructor:

```bash
python -m pytest tests/ -v                     # via the gltest pytest plugin
python tests/test_deadline_and_postpone.py     # standalone, no pytest
```

**50 tests, 25 cases × 2 leagues.** They cover:

- **League wiring** — `league` and `match_id` stored and returned; the two sources are exactly the BBC and ESPN pages for that date; the constructor derives them when passed `""`; an unknown league code reverts; the resolution prompt names the right competition (asserted by matching the LLM mock on the competition name).
- **Betting deadline** — late entry at exact kickoff, mid-match, and after full time; irreversibility after resolve.
- **Settlement** — the happy resolve→claim path, and that an unfinished/conflicting read (`winner = -1`) leaves the market open.
- **Postponement policy** — too-early revert, confirmed postponement, abandoned-after-play, a finished match that can't be refunded, conflicting sources in both directions, unavailable secondary (explicit and not), and an "unknown" secondary.
- **Refund gating** — `refund()` reverts until the contract itself reports `refunding`, even past the grace window.

The mock BBC/ESPN pages deliberately include a decoy fixture from another competition, mirroring the real date pages the contract has to read past.

---

## Known limitations / honest caveats

- **Bradbury finality is slow and occasionally stalls.** A stake can sit in `PROPOSING` for minutes to hours before it finalizes, so pools and My Picks update on a lag. This is the testnet, not the app.
- **Markets are deployed in waves.** Fixtures whose kickoff has already passed are skipped (betting would be closed), so only upcoming matches get a market.
- **AI Call badges are sparse until close to kickoff** — the cron only predicts a fixture ~1 day before it's played.
- **Resolution reads BBC (primary) + ESPN (secondary)** and only settles when they agree; if ESPN can't be rendered it falls back to BBC alone.
- **Two clubs render a monogram instead of a crest** (Le Mans, Elversberg) until `generate_fixtures.py --write-crests` is run against the live API.
- **`fixtures.json` ships empty by design.** Kickoff times are the on-chain betting deadline, so they're always generated from live data rather than committed guesses — `deploy.js` refuses to run without them.
- **Testnet only.** GEN here has no real value. Nothing about this is financial advice or a real-money product.

---

## Built with

**GenLayer** (Intelligent Contracts in Python, LLM consensus, in-contract web rendering) · **genlayer-js** · **Vercel** (frontends + serverless cron) · **Supabase** (Postgres read-mirror) · **Ably** (real-time broadcasts, optional) · **football-data.org** (fixtures + live scores, competitions `FL1` and `BL1`) · **BBC Sport + ESPN** (dual-source resolution) · **RainbowKit + wagmi** (the Next.js build) · **vanilla HTML/CSS/JS** (the canonical frontend).

---

Built on GenLayer Bradbury — testnet only, no real value.
