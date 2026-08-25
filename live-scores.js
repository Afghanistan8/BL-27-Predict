// live-scores.js
// Local/manual twin of cron/api/live-scores.js — same logic, runnable from a
// terminal so you can watch a match day without deploying.
//
// Polls football-data.org for every fixture inside its kickoff window (both
// Ligue 1 and the Bundesliga in one batched request), mirrors changes to
// Supabase, and broadcasts over Ably when ABLY_API_KEY is set.
//
// Run: node live-scores.js           (one pass)
//      node live-scores.js --watch   (loop every 60s until Ctrl-C)

import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import 'dotenv/config';

const { SUPABASE_URL, SUPABASE_SERVICE_KEY, FOOTBALL_DATA_API_KEY, ABLY_API_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY || !FOOTBALL_DATA_API_KEY) {
  console.error('Missing env. Need SUPABASE_URL, SUPABASE_SERVICE_KEY, FOOTBALL_DATA_API_KEY');
  process.exit(1);
}

const watch = process.argv.includes('--watch');
const FD_ID_BATCH = 100;

const sb = createSupabaseClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

// Ably is optional — without it the mirror still updates, the UI just polls.
let channel = null;
if (ABLY_API_KEY) {
  const { default: Ably } = await import('ably');
  channel = new Ably.Rest(ABLY_API_KEY).channels.get('live-scores');
}

function mapStatus(fd) {
  switch (fd) {
    case 'SCHEDULED':
    case 'TIMED':       return 'scheduled';
    case 'IN_PLAY':
    case 'PAUSED':      return 'live';
    case 'FINISHED':    return 'finished';
    // Off-chain HINT only — never the on-chain 'refunding' state.
    case 'POSTPONED':
    case 'CANCELLED':
    case 'SUSPENDED':   return 'postponed_pending';
    default:            return 'scheduled';
  }
}

function liveMinute(fd) {
  if (fd.status === 'IN_PLAY') return fd.minute ? String(fd.minute) : 'LIVE';
  if (fd.status === 'PAUSED') return 'HT';
  if (fd.status === 'FINISHED') return 'FT';
  return null;
}

const isInWindow = (now, ts) => now >= ts - 4 * 3600 && now <= ts + 5 * 3600;
const chunk = (a, n) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function tick() {
  const now = Math.floor(Date.now() / 1000);

  const { data: matches, error } = await sb
    .from('matches')
    .select('match_id, external_match_id, league, home, away, kickoff_ts, status, live_score_home, live_score_away, live_minute')
    .not('external_match_id', 'is', null);
  if (error) throw error;

  const candidates = matches.filter((m) => isInWindow(now, m.kickoff_ts));
  if (!candidates.length) {
    console.log(`[${new Date().toISOString()}] no matches in window`);
    return;
  }

  const fdById = new Map();
  for (const batch of chunk(candidates, FD_ID_BATCH)) {
    const ids = batch.map((m) => m.external_match_id).join(',');
    const res = await fetch(`https://api.football-data.org/v4/matches?ids=${ids}`, {
      headers: { 'X-Auth-Token': FOOTBALL_DATA_API_KEY },
    });
    if (!res.ok) throw new Error(`football-data ${res.status}: ${await res.text()}`);
    const data = await res.json();
    for (const m of data.matches || []) fdById.set(String(m.id), m);
  }

  let changed = 0;
  for (const ours of candidates) {
    const fd = fdById.get(String(ours.external_match_id));
    if (!fd) continue;

    const update = {
      live_score_home: fd.score?.fullTime?.home ?? 0,
      live_score_away: fd.score?.fullTime?.away ?? 0,
      live_minute:     liveMinute(fd),
      status:          mapStatus(fd.status),
      updated_at:      new Date().toISOString(),
    };

    const same =
      ours.live_score_home === update.live_score_home &&
      ours.live_score_away === update.live_score_away &&
      ours.live_minute === update.live_minute &&
      ours.status === update.status;
    if (same) continue;

    // Never downgrade a market the CHAIN has already settled.
    if (ours.status === 'resolved' || ours.status === 'refunding') continue;

    const { error: upErr } = await sb.from('matches').update(update).eq('match_id', ours.match_id);
    if (upErr) { console.error(`  ✗ ${ours.match_id}: ${upErr.message}`); continue; }

    if (channel) {
      await channel.publish('score-update', {
        match_id: ours.match_id, league: ours.league, home: ours.home, away: ours.away, ...update,
      }).catch((e) => console.warn('  ably publish failed:', e.message));
    }

    console.log(
      `  ${ours.match_id} [${ours.league}] ${ours.home} ${update.live_score_home}-${update.live_score_away} ${ours.away}` +
      `  (${update.live_minute || update.status})`
    );
    changed++;
  }

  console.log(`[${new Date().toISOString()}] ${candidates.length} in window, ${changed} changed`);
}

if (watch) {
  console.log('Watching live scores (Ctrl-C to stop)…');
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try { await tick(); } catch (e) { console.error('tick failed:', e.message); }
    await sleep(60_000);
  }
} else {
  await tick();
}
