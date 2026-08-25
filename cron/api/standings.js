// api/standings.js
// Vercel API route — called by the cron scheduler on a schedule.
// Scrapes BOTH league tables from BBC Sport and mirrors them to Supabase,
// so the frontend "Table" tab reads sub-second from Postgres.
//
//   Ligue 1    https://www.bbc.com/sport/football/french-ligue-one/table
//   Bundesliga https://www.bbc.com/sport/football/german-bundesliga/table
//
// BBC is the authoritative source — the same publisher the market contracts
// resolve against — and it carries the correct 2026/27 clubs. football-data.org's
// free tier serves stale prior-season standings until the new season actually
// kicks off.
//
// Pure-regex HTML parse: no jsdom / no new dependency. Crests come from the
// shared club registry (cron/lib/teams.js), which maps every club to its
// football-data CDN badge — the same badges the match cards use.
//
// Rows are stored league-scoped: primary key (league, team_id). Each league is
// replaced independently, so a failure scraping one table never wipes the other.

import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { teamMeta, crestUrl, fallbackTeamId } from '../lib/teams.js';

const LEAGUES = [
  { code: 'FL1', name: 'Ligue 1',    url: 'https://www.bbc.com/sport/football/french-ligue-one/table' },
  { code: 'BL1', name: 'Bundesliga', url: 'https://www.bbc.com/sport/football/german-bundesliga/table' },
];

// BBC's form cell strips to a run-on of result words + single-letter badges,
// e.g. "No ResultNo ResultNo ResultNo ResultNo ResultWResult Win". Extract just
// the real outcomes (Win/Draw/Loss/Defeat, ignoring "No Result" placeholders),
// map to W/D/L, keep the last 5, and return them comma-separated so the frontend
// can render one dot per result instead of the whole garbled string.
function parseForm(raw) {
  const words = String(raw || '').match(/Win|Draw|Loss|Defeat/gi) || [];
  const letters = words.map((w) => {
    const l = w.toLowerCase();
    if (l === 'win') return 'W';
    if (l === 'draw') return 'D';
    return 'L'; // loss / defeat
  });
  return letters.slice(-5).join(',');
}

// Decode the HTML entities BBC emits in team names. German and French club
// names bring accents (Köln, Nîmes) and apostrophes (Borussia M&#x27;gladbach)
// through as named OR numeric entities, so handle both forms.
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

// Scrape one BBC league table into normalized rows.
async function scrapeLeague(league) {
  const bbcRes = await fetch(league.url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
  });
  if (!bbcRes.ok) {
    throw new Error(`bbc fetch ${league.code} failed: HTTP ${bbcRes.status}`);
  }
  const html = await bbcRes.text();

  const tableMatch = html.match(/<table[\s\S]*?<\/table>/);
  if (!tableMatch) return [];

  const trs = [...tableMatch[0].matchAll(/<tr[\s\S]*?<\/tr>/g)].map((m) => m[0]);
  const now = new Date().toISOString();
  const parsed = [];

  for (const tr of trs) {
    const cells = [...tr.matchAll(/<t[dh][\s\S]*?<\/t[dh]>/g)].map((c) =>
      c[0].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
    );
    if (cells.length < 10) continue;
    if (/^team$/i.test(cells[0])) continue; // header row

    // First cell is "1Marseille" / "3Bayern Munich" (position glued to name)
    const posAndTeam = cells[0];
    const posMatch = posAndTeam.match(/^(\d+)/);
    if (!posMatch) continue;
    const position = Number(posMatch[1]);
    const team = decodeEntities(posAndTeam.slice(posMatch[1].length).trim());
    if (!team) continue;

    // Look the club up WITHIN its league, so a shared surname can never pull in
    // a club from the other country.
    const meta = teamMeta(team, league.code);

    parsed.push({
      league:          league.code,
      team_id:         meta ? meta.id : fallbackTeamId(league.code, position),
      position,
      team,
      short_name:      meta ? meta.bbc : team,
      crest:           crestUrl(team, league.code),
      played:          Number(cells[1]) || 0,
      won:             Number(cells[2]) || 0,
      draw:            Number(cells[3]) || 0,
      lost:            Number(cells[4]) || 0,
      goals_for:       Number(cells[5]) || 0,
      goals_against:   Number(cells[6]) || 0,
      goal_difference: Number(cells[7]) || 0,
      points:          Number(cells[8]) || 0,
      form:            parseForm(cells[9]),
      updated_at:      now,
    });
  }

  return parsed;
}

export default async function handler(req, res) {
  const authHeader = req.headers.authorization;
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    return res.status(500).json({ error: 'missing env vars' });
  }

  const sb = createSupabaseClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
  const out = { ok: true, leagues: {}, errors: [] };

  // Each league is scraped and replaced INDEPENDENTLY: if BBC changes one page's
  // markup, the other league's table stays live and correct.
  for (const league of LEAGUES) {
    try {
      const rows = await scrapeLeague(league);
      if (rows.length === 0) {
        out.leagues[league.code] = { rows: 0, note: 'parsed 0 rows — table not published yet?' };
        continue;
      }

      // Replace this league's rows: clear stale ones, then insert the fresh set.
      // (The team_id set changes between seasons, so upsert alone would leave
      // last season's relegated clubs behind — delete-then-insert keeps it exact.)
      const { error: delErr } = await sb.from('standings').delete().eq('league', league.code);
      if (delErr) throw new Error(`standings.delete(${league.code}): ${delErr.message}`);

      const { error: insErr } = await sb.from('standings').insert(rows);
      if (insErr) throw new Error(`standings.insert(${league.code}): ${insErr.message}`);

      const unmapped = rows.filter((r) => !r.crest).map((r) => r.team);
      out.leagues[league.code] = {
        rows: rows.length,
        ...(unmapped.length ? { unmapped_crests: unmapped } : {}),
      };
    } catch (err) {
      out.ok = false;
      out.errors.push({ league: league.code, error: err.message });
      out.leagues[league.code] = { rows: 0, error: err.message };
    }
  }

  out.updated_at = new Date().toISOString();
  return res.status(out.ok ? 200 : 502).json(out);
}
