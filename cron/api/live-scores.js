// api/live-scores.js
// Vercel API route — called by the cron scheduler on a schedule.
//
// Pulls live scores for BOTH competitions from football-data.org, mirrors the
// changes into Supabase, and (optionally) broadcasts them over Ably so open
// pages update without a refresh.
//
// Matches are fetched by their football-data ids (stored as external_match_id
// by generate_fixtures.py / deploy.js), so a single batched request covers
// Ligue 1 and the Bundesliga at once — no per-competition calls, no extra
// rate-limit pressure on the free tier.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_KEY, FOOTBALL_DATA_API_KEY,
//      CRON_SECRET, ABLY_API_KEY (optional)

import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import Ably from 'ably';

// football-data.org batches at most 100 ids per /v4/matches call.
const FD_ID_BATCH = 100;

// ---------- helpers ----------
function mapStatus(fd) {
  switch (fd) {
    case 'SCHEDULED':
    case 'TIMED':       return 'scheduled';
    case 'IN_PLAY':
    case 'PAUSED':      return 'live';
    case 'FINISHED':    return 'finished';
    // Off-chain postponement HINT only (from football-data). This must NOT be
    // confused with the on-chain 'refunding' state: 'postponed_pending' means
    // "a source says this was called off" — refunds are NOT claimable until
    // mark_postponed() runs on-chain and the contract itself reports
    // STATUS_REFUNDING. The mirror never writes 'refunding' here.
    case 'POSTPONED':
    case 'CANCELLED':
    case 'SUSPENDED':   return 'postponed_pending';
    default:            return 'scheduled';
  }
}

function liveMinute(fd) {
  if (fd.status === 'IN_PLAY') {
    if (fd.minute) return String(fd.minute);
    return 'LIVE';
  }
  if (fd.status === 'PAUSED') return 'HT';
  if (fd.status === 'FINISHED') return 'FT';
  return null;
}

function isInWindow(now, kickoff_ts) {
  return now >= kickoff_ts - 4 * 3600 && now <= kickoff_ts + 5 * 3600;
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// ---------- handler ----------
export default async function handler(req, res) {
  // Cron auth: the scheduler sends a bearer token equal to the CRON_SECRET env var
  const authHeader = req.headers.authorization;
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  const {
    SUPABASE_URL,
    SUPABASE_SERVICE_KEY,
    FOOTBALL_DATA_API_KEY,
    ABLY_API_KEY,
  } = process.env;

  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY || !FOOTBALL_DATA_API_KEY) {
    return res.status(500).json({ error: 'missing env vars' });
  }

  const sb = createSupabaseClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

  // Ably is OPTIONAL: without a key the mirror still updates, the UI just polls
  // instead of receiving pushes. Never fail the tick over a missing broadcast.
  let channel = null;
  if (ABLY_API_KEY) {
    try {
      channel = new Ably.Rest(ABLY_API_KEY).channels.get('live-scores');
    } catch (e) {
      console.warn('Ably init failed; continuing without broadcast:', e.message);
    }
  }

  try {
    const now = Math.floor(Date.now() / 1000);

    // 1. Get matches with external IDs (both leagues)
    const { data: matches, error } = await sb
      .from('matches')
      .select('match_id, external_match_id, league, home, away, kickoff_ts, status, live_score_home, live_score_away, live_minute')
      .not('external_match_id', 'is', null);
    if (error) throw error;

    const candidates = matches.filter((m) => isInWindow(now, m.kickoff_ts));
    if (candidates.length === 0) {
      return res.status(200).json({ ok: true, message: 'no matches in window', changed: 0 });
    }

    // 2. Batch fetch from football-data (chunked; both competitions in one go)
    const fdById = new Map();
    for (const batch of chunk(candidates, FD_ID_BATCH)) {
      const ids = batch.map((m) => m.external_match_id).join(',');
      const fdRes = await fetch(
        `https://api.football-data.org/v4/matches?ids=${ids}`,
        { headers: { 'X-Auth-Token': FOOTBALL_DATA_API_KEY } }
      );
      if (!fdRes.ok) {
        const text = await fdRes.text();
        return res.status(502).json({ error: 'football-data fail', status: fdRes.status, body: text });
      }
      const fdData = await fdRes.json();
      for (const m of fdData.matches || []) fdById.set(String(m.id), m);
    }

    // 3. Diff + write changes
    let changed = 0;
    const updates = [];
    const byLeague = { FL1: 0, BL1: 0 };

    for (const ours of candidates) {
      // Supabase returns external_match_id as a NUMBER (bigint), but fdById is
      // keyed by String(m.id) — coerce so the lookup actually matches.
      const fd = fdById.get(String(ours.external_match_id));
      if (!fd) continue;

      const newScoreHome = fd.score?.fullTime?.home ?? null;
      const newScoreAway = fd.score?.fullTime?.away ?? null;
      const newMinute    = liveMinute(fd);
      const newStatus    = mapStatus(fd.status);

      const noChange =
        ours.live_score_home === (newScoreHome ?? 0) &&
        ours.live_score_away === (newScoreAway ?? 0) &&
        ours.live_minute === newMinute &&
        ours.status === newStatus;
      if (noChange) continue;

      // Never downgrade a settled market. Once the CHAIN has spoken (resolved /
      // refunding, written by resolve-matches.js), an off-chain feed must not
      // push the row back to 'finished' or 'postponed_pending'.
      if (ours.status === 'resolved' || ours.status === 'refunding') continue;

      const update = {
        live_score_home: newScoreHome ?? 0,
        live_score_away: newScoreAway ?? 0,
        live_minute:     newMinute,
        status:          newStatus,
        updated_at:      new Date().toISOString(),
      };

      const { error: upErr } = await sb
        .from('matches')
        .update(update)
        .eq('match_id', ours.match_id);
      if (upErr) continue;

      if (channel) {
        try {
          await channel.publish('score-update', {
            match_id: ours.match_id,
            league: ours.league,
            home: ours.home,
            away: ours.away,
            ...update,
          });
        } catch (e) {
          console.warn('Ably publish failed:', e.message);
        }
      }

      updates.push({
        match_id: ours.match_id,
        league: ours.league,
        score: `${update.live_score_home}-${update.live_score_away}`,
        minute: update.live_minute,
        status: update.status,
      });
      byLeague[ours.league] = (byLeague[ours.league] || 0) + 1;
      changed++;
    }

    return res.status(200).json({
      ok: true,
      candidates: candidates.length,
      changed,
      by_league: byLeague,
      broadcast: Boolean(channel),
      updates,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
