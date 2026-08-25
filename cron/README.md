# BL'27 Predict — Cron backend (Vercel)

Six serverless endpoints. Four run on a schedule and drive the autonomous
behaviour; two are public, chain-verified write paths the frontend calls.

Everything here covers **both leagues at once** — Ligue 1 (`FL1`) and the
Bundesliga (`BL1`) — because the mirror carries a `league` column and the
contracts each know their own competition.

```
cron/
├── api/
│   ├── resolve-matches.js   ← scheduled: submits resolve(), polls consensus
│   ├── predict-matches.js   ← scheduled: fires the AI Call before kickoff
│   ├── standings.js         ← scheduled: scrapes BOTH BBC league tables
│   ├── live-scores.js       ← scheduled: football-data.org live scores
│   ├── mark-postponed.js    ← on demand: verified postponement → refunds
│   ├── mirror-prediction.js ← public: chain-verified prediction mirror
│   └── set-username.js      ← public: signature-verified username claim
├── lib/teams.js             ← shared club registry (crest ids, aliases)
├── vercel.json              ← cron schedule + per-function timeouts
└── package.json
```

## What each endpoint does

| Endpoint | Cadence | What it does |
|---|---|---|
| `/api/resolve-matches` | ~10 min | Submits `resolve()` for finished matches (both leagues, interleaved so neither starves), polls consensus on later ticks, retries stuck ones |
| `/api/predict-matches` | ~30 min | Fires `predict(match_id, home, away, date, league)` on the single AI contract ~1 day before kickoff; mirrors stored picks |
| `/api/standings` | ~3 hours | Scrapes the **BBC Sport** Ligue 1 **and** Bundesliga tables → `standings` (each league replaced independently) |
| `/api/live-scores` | ~5 min | Pulls live scores for both competitions from football-data.org in one batched call, mirrors + broadcasts via Ably (optional) |
| `/api/mark-postponed` | on demand | Submits `mark_postponed()`, waits for finality, and mirrors `refunding` **only** if the contract itself says so |
| `/api/mirror-prediction` | public | Reads the contract and writes only what the chain proves — no forged rows |
| `/api/set-username` | public | Verifies a `personal_sign` signature before writing a username |

All four scheduled endpoints require `Authorization: Bearer <CRON_SECRET>`.
The two public ones don't — they're safe without it because neither can write
anything the chain (or a wallet signature) doesn't already prove.

## Deploy

### 1. Install the Vercel CLI (if needed)

```bash
npm install -g vercel
```

### 2. Log in

```bash
vercel login
```

### 3. Deploy

From inside the `cron/` folder:

```bash
vercel
```

Accept the defaults; name the project `bl27-predict-cron`.

### 4. Add environment variables

Vercel dashboard → your project → **Settings** → **Environment Variables**:

| Key | Value |
|---|---|
| `PRIVATE_KEY` | Server wallet that pays gas — must be the AIPredictor admin |
| `AI_PREDICTOR_ADDRESS` | From `deploy-ai.js` / `ai_predictor_address.txt` |
| `SUPABASE_URL` | Your Supabase project URL |
| `SUPABASE_SERVICE_KEY` | Supabase secret key (`sb_secret_…`) |
| `FOOTBALL_DATA_API_KEY` | football-data.org API token |
| `ABLY_API_KEY` | Ably root key — **optional**, live-scores skips broadcasting without it |
| `CRON_SECRET` | Any random string — e.g. `openssl rand -hex 16` |

Set each for the **Production** environment.

### 5. Redeploy to apply

```bash
vercel --prod
```

### 6. Test

```bash
curl https://YOUR-DEPLOY.vercel.app/api/standings -H "Authorization: Bearer YOUR_CRON_SECRET"
```

Expected (once both tables are published):

```json
{ "ok": true, "leagues": { "FL1": { "rows": 18 }, "BL1": { "rows": 18 } } }
```

And for live scores, outside a match window:

```json
{ "ok": true, "message": "no matches in window", "changed": 0 }
```

## Cron schedule

`vercel.json` declares the four scheduled paths. Vercel's Hobby plan only runs
crons **once a day**, which is far too slow for a live match day — the schedules
in `vercel.json` reflect that limit and exist mainly so the endpoints are
registered.

For real cadence, point an external scheduler (e.g. [cron-job.org](https://cron-job.org))
at the deployed URLs with the `Authorization: Bearer <CRON_SECRET>` header:

| URL | Every |
|---|---|
| `/api/live-scores` | 5 min |
| `/api/resolve-matches` | 10 min |
| `/api/predict-matches` | 30 min |
| `/api/standings` | 3 hours |
| `/api/mark-postponed` | 6 hours (optional; only acts on flagged fixtures) |

## Monitoring

Vercel dashboard → your project → **Logs**. Every endpoint returns a `log` array
in its JSON response describing exactly what it did that tick, and
`by_league` counters so you can see the two competitions being serviced fairly.
