-- schema.sql — complete Supabase schema for BL'27 Predict
--                (2026/27 French Ligue 1 + German Bundesliga)
--
-- Run this ONCE in the Supabase SQL editor for your project.
-- It is the single source of truth: it includes the standings and
-- ai_predictions tables too, so you do NOT need to run standings.sql /
-- ai_predictions.sql separately (they're kept only for reference).
--
-- Safe to re-run: every statement is idempotent, and the `league` columns are
-- added with ALTER ... ADD COLUMN IF NOT EXISTS so an existing single-league
-- database migrates forward in place.
--
-- The frontend uses the PUBLISHABLE key (RLS-restricted): it needs to SELECT
-- everything and nothing more. The backend/cron uses the SECRET key, which
-- bypasses RLS. Trust lives on-chain; these tables are a fast mirror.

-- ============================================================ matches
create table if not exists public.matches (
  match_id          text primary key,
  contract_address  text,
  -- 'FL1' (French Ligue 1) | 'BL1' (German Bundesliga). Written by deploy.js
  -- from fixtures.json; every read path filters and badges on it.
  league            text not null default 'FL1',
  home              text not null default '',
  away              text not null default '',
  kickoff_ts        bigint,
  matchday          int,
  external_match_id bigint,
  status            text not null default 'scheduled',
  -- Lifecycle. IMPORTANT: 'refunding' is the ONLY claimable refund state, and
  -- it is copied from the CONTRACT (get_match_info) only after a verified
  -- mark_postponed(). 'postponed_pending' is an OFF-CHAIN hint written by
  -- live-scores (football-data POSTPONED/CANCELLED/SUSPENDED) — it is NOT
  -- claimable and must never be treated as 'refunding' by any client.
  --   scheduled | live | finished | resolved | refunding | postponed_pending
  result            text,                                -- home|draw|away
  final_score       text,
  live_score_home   int,
  live_score_away   int,
  live_minute       text,
  updated_at        timestamptz default now()
);

-- Forward-migrate an existing single-league database.
alter table public.matches add column if not exists league text not null default 'FL1';

create index if not exists matches_kickoff_idx on public.matches (kickoff_ts);
create index if not exists matches_status_idx  on public.matches (status);
create index if not exists matches_league_idx  on public.matches (league);
-- The home screen's default view: one league's upcoming fixtures, in order.
create index if not exists matches_league_kickoff_idx on public.matches (league, kickoff_ts);

-- Only the two league codes this app deploys markets for.
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'matches_league_check'
  ) then
    alter table public.matches
      add constraint matches_league_check check (league in ('FL1', 'BL1'));
  end if;
end $$;

-- ============================================================ pools (display mirror)
create table if not exists public.pools (
  match_id       text primary key references public.matches(match_id) on delete cascade,
  pool_home_wei  numeric(78,0) not null default 0,
  pool_draw_wei  numeric(78,0) not null default 0,
  pool_away_wei  numeric(78,0) not null default 0,
  total_wei      numeric(78,0) not null default 0,
  updated_at     timestamptz default now()
);

-- ============================================================ users
create table if not exists public.users (
  user_address  text primary key,
  username      text unique,
  created_at    timestamptz default now()
);

-- ============================================================ predictions (mirror)
create table if not exists public.predictions (
  id                bigint generated always as identity primary key,
  match_id          text not null,
  user_address      text not null,
  pick              text not null,               -- home|draw|away
  stake_wei         numeric(78,0) not null default 0,
  tx_hash           text,
  contract_address  text,
  claimed           boolean not null default false,
  refunded          boolean not null default false,
  claim_tx_hash     text,
  refund_tx_hash    text,
  submitted_at      timestamptz default now(),
  unique (match_id, user_address)
);
create index if not exists predictions_match_idx on public.predictions (match_id);
create index if not exists predictions_user_idx  on public.predictions (user_address);

-- ============================================================ resolutions_log (cron)
create table if not exists public.resolutions_log (
  id                bigint generated always as identity primary key,
  match_id          text not null,
  contract_address  text,
  tx_hash           text,
  status            text not null default 'pending',  -- pending|completed|failed
  submitted_at      timestamptz default now(),
  completed_at      timestamptz,
  final_status      text,
  final_result      text,
  final_score       text,
  error             text
);
create index if not exists resolutions_status_idx on public.resolutions_log (status);

-- ============================================================ standings (Table tab)
--
-- League-aware: ONE table holds both competitions, keyed by (league, team_id).
-- A single table (rather than two) keeps the frontend query trivial — filter on
-- `league`, order by `position` — and lets the Table tab show both side by side.
create table if not exists public.standings (
  league           text    not null default 'FL1',
  team_id          bigint  not null,
  position         int,
  team             text,
  short_name       text,
  crest            text,
  played           int,
  won              int,
  draw             int,
  lost             int,
  goals_for        int,
  goals_against    int,
  goal_difference  int,
  points           int,
  form             text,
  updated_at       timestamptz default now(),
  primary key (league, team_id)
);
create index if not exists standings_league_position_idx
  on public.standings (league, position);

-- ============================================================ ai_predictions (AI Call)
create table if not exists public.ai_predictions (
  match_id      text primary key,          -- same id the market + AIPredictor use
  league        text not null default 'FL1',
  home          text not null default '',
  away          text not null default '',
  date          text not null default '',  -- YYYY-MM-DD
  pick          text,                      -- 'home' | 'draw' | 'away'
  confidence    text,                      -- 'low' | 'medium' | 'high'
  reason        text,                      -- one-line rationale
  status        text not null default 'pending',  -- pending|stored|failed
  tx_hash       text,
  error         text,
  submitted_at  timestamptz,
  stored_at     timestamptz
);
alter table public.ai_predictions add column if not exists league text not null default 'FL1';
create index if not exists ai_predictions_status_idx on public.ai_predictions (status);
create index if not exists ai_predictions_league_idx on public.ai_predictions (league);

-- ============================================================ leaderboard (view)
--
-- A convenience read-model over the mirror. The frontend also computes the
-- leaderboard client-side (so it works before this view exists), but selecting
-- it directly is cheaper on large seasons.
create or replace view public.leaderboard as
select
  p.user_address,
  u.username,
  count(*)                                                        as total_predictions,
  count(*) filter (
    where m.status in ('resolved', 'finished') and m.result = p.pick
  )                                                               as wins,
  count(*) filter (
    where m.status in ('resolved', 'finished')
      and m.result is not null and m.result <> '' and m.result <> p.pick
  )                                                               as losses,
  sum(p.stake_wei)                                                as staked_wei,
  count(*) filter (where m.league = 'FL1')                        as fl1_predictions,
  count(*) filter (where m.league = 'BL1')                        as bl1_predictions
from public.predictions p
left join public.matches m on m.match_id = p.match_id
left join public.users   u on lower(u.user_address) = lower(p.user_address)
group by p.user_address, u.username;

-- ============================================================ RLS
alter table public.matches         enable row level security;
alter table public.pools           enable row level security;
alter table public.users           enable row level security;
alter table public.predictions     enable row level security;
alter table public.resolutions_log enable row level security;
alter table public.standings       enable row level security;
alter table public.ai_predictions  enable row level security;

-- Public read on everything the frontend renders.
do $$
declare t text;
begin
  foreach t in array array['matches','pools','users','predictions','standings','ai_predictions']
  loop
    execute format('drop policy if exists "%s public read" on public.%I', t, t);
    execute format('create policy "%s public read" on public.%I for select using (true)', t, t);
  end loop;
end $$;

-- WRITES ARE SERVICE-ROLE ONLY.
--
-- The publishable/anon key can SELECT but can NOT insert or update anything.
-- Granting public INSERT/UPDATE on predictions + users so the browser could
-- mirror a stake directly would let anyone forge leaderboard rows with the
-- publishable key. Don't.
--
-- All writes go through the /api/mirror-prediction endpoint, which reads the
-- contract (the real source of truth) with the SERVICE key and only writes what
-- the chain already proves. The service role bypasses RLS, so no public write
-- policy is needed — and none should exist.

-- Explicitly drop any public write policies in case this runs on a project that
-- still has them from a previous version of this file.
drop policy if exists "predictions public insert" on public.predictions;
drop policy if exists "predictions public update" on public.predictions;
drop policy if exists "users public insert"       on public.users;

-- resolutions_log has no public policy => only the service key touches it.
