// match-ids.js
// Idempotent backfill/repair — fetches Ligue 1 (FL1) and Bundesliga (BL1)
// matches from football-data.org, matches each against our Supabase `matches`
// rows by team names WITHIN the same league, and writes the football-data match
// id into external_match_id plus the authoritative UTC kickoff.
//
// generate_fixtures.py already sets both, so this is only needed to repair rows
// deployed before external IDs were captured, or after a schedule change moved
// a kickoff.
//
// Matching is league-scoped: a French and a German club can share a surname, so
// a global (home|away) key could pair the wrong fixture. Every lookup key is
// prefixed with the competition code.
//
// Run: node match-ids.js            (both leagues)
//      node match-ids.js --league BL1
//      node match-ids.js --dry      (report only, write nothing)

import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { teamMeta, nameKey } from './cron/lib/teams.js';
import 'dotenv/config';

const { SUPABASE_URL, SUPABASE_SERVICE_KEY, FOOTBALL_DATA_API_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY || !FOOTBALL_DATA_API_KEY) {
  console.error('Missing env. Need SUPABASE_URL, SUPABASE_SERVICE_KEY, FOOTBALL_DATA_API_KEY');
  process.exit(1);
}

const argValue = (flag) => {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : null;
};
const dry = process.argv.includes('--dry');
const onlyLeague = argValue('--league')?.toUpperCase() || null;
if (onlyLeague && !['FL1', 'BL1'].includes(onlyLeague)) {
  console.error(`Unknown --league '${onlyLeague}' (expected FL1 or BL1)`);
  process.exit(1);
}
const LEAGUES = onlyLeague ? [onlyLeague] : ['FL1', 'BL1'];
const SEASON = 2026;

const sb = createSupabaseClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

// ---------- 1. Fetch fixtures from football-data.org, per competition ----------
const fdLookup = new Map();
for (const league of LEAGUES) {
  console.log(`Fetching ${league} fixtures from football-data.org…`);
  const res = await fetch(
    `https://api.football-data.org/v4/competitions/${league}/matches?season=${SEASON}`,
    { headers: { 'X-Auth-Token': FOOTBALL_DATA_API_KEY } }
  );
  if (!res.ok) {
    console.error(`  football-data.org error: ${res.status} ${await res.text()}`);
    process.exit(1);
  }
  const data = await res.json();
  console.log(`  got ${data.matches.length} matches`);
  for (const m of data.matches) {
    fdLookup.set(keyFor(league, m.homeTeam, m.awayTeam), m);
  }
}
console.log('');

// ---------- 2. Load our matches from Supabase ----------
let query = sb.from('matches').select('match_id, league, home, away, kickoff_ts, external_match_id');
if (onlyLeague) query = query.eq('league', onlyLeague);
const { data: ourMatches, error } = await query;
if (error) {
  console.error(`Supabase error: ${error.message}`);
  process.exit(1);
}
console.log(`Got ${ourMatches.length} matches from Supabase\n`);

// ---------- 3. League-scoped name normalisation ----------
//
// Both sides are reduced to the SAME canonical label — the shared club registry
// in cron/lib/teams.js — so "Paris Saint-Germain FC" (football-data) and
// "Paris Saint-Germain" (BBC, what we store) collapse to one key, while
// "Paris FC" stays distinct.
function canonical(name, league) {
  const meta = teamMeta(name, league);
  return meta ? nameKey(meta.bbc) : nameKey(name);
}

// A football-data team object, or a plain stored string.
function canonicalOf(team, league) {
  if (typeof team === 'string') return canonical(team, league);
  for (const candidate of [team?.shortName, team?.name, team?.tla]) {
    if (!candidate) continue;
    const meta = teamMeta(candidate, league);
    if (meta) return nameKey(meta.bbc);
  }
  return canonical(team?.shortName || team?.name || '', league);
}

function keyFor(league, home, away) {
  return `${league}|${canonicalOf(home, league)}|${canonicalOf(away, league)}`;
}

// ---------- 4. Update each Supabase row ----------
let updated = 0;
let unchanged = 0;
const unmatched = [];

for (const m of ourMatches) {
  const league = m.league || 'FL1';
  const k = keyFor(league, m.home, m.away);
  const fdMatch = fdLookup.get(k);

  if (!fdMatch) {
    unmatched.push({ match_id: m.match_id, key: k });
    continue;
  }

  // football-data is the authoritative schedule source: trust their UTC kickoff.
  const correctKickoff = Math.floor(new Date(fdMatch.utcDate).getTime() / 1000);
  const correctExternalId = fdMatch.id;

  const timeWrong = Number(m.kickoff_ts) !== correctKickoff;
  const idWrong = Number(m.external_match_id) !== Number(correctExternalId);
  if (!timeWrong && !idWrong) { unchanged++; continue; }

  const note = timeWrong ? ` (kickoff corrected: ${m.kickoff_ts} -> ${correctKickoff})` : '';
  if (dry) {
    console.log(`  ~ ${m.match_id} [${league}] ${m.home} vs ${m.away} -> ${correctExternalId}${note}`);
    updated++;
    continue;
  }

  const { error: upErr } = await sb
    .from('matches')
    .update({ external_match_id: correctExternalId, kickoff_ts: correctKickoff })
    .eq('match_id', m.match_id);

  if (upErr) {
    console.error(`  ✗ ${m.match_id}: ${upErr.message}`);
    continue;
  }

  console.log(`  ✓ ${m.match_id} [${league}] ${m.home} vs ${m.away} -> ${correctExternalId}${note}`);
  updated++;
}

// ---------- 5. Summary ----------
console.log(`\n========== DONE${dry ? ' (dry run — nothing written)' : ''} ==========`);
console.log(`Updated:    ${updated}`);
console.log(`Unchanged:  ${unchanged}`);
console.log(`Unmatched:  ${unmatched.length}`);
if (unmatched.length) {
  console.log(`\nUnmatched rows — add the missing spelling to cron/lib/teams.js aliases:`);
  unmatched.forEach((u) => console.log(`  ${u.match_id}: key="${u.key}"`));
}
