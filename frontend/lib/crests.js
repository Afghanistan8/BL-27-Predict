/* lib/crests.js — Maps Ligue 1 + Bundesliga club names to crest images.
 *
 * The registry itself lives in ./crests.data.js (shared shape with
 * cron/lib/teams.js) so the badge shown on a match card is the same badge the
 * standings pipeline stores. Crest URLs come from football-data.org's stable
 * CDN, keyed by their team id.
 *
 * Lookups are league-aware where the caller knows the league, because a bare
 * surname can plausibly exist in both countries — passing the league stops a
 * French club ever borrowing a German badge.
 *
 * Any club we don't have mapped renders a monogram fallback instead of a broken
 * image. Run `python generate_fixtures.py --write-crests` to rebuild the
 * registry from live API data and close those gaps.
 */

import { TEAMS, teamMeta, crestUrl } from './crests.data.js';

export { TEAMS, teamMeta };

/** Crest URL for a team name, or '' when the club isn't in the registry. */
export function getCrestUrl(team, league) {
  return crestUrl(team, league);
}

/** The league a club belongs to, when we know it ('' otherwise). */
export function leagueOf(team) {
  return teamMeta(team)?.league || '';
}

/**
 * Up-to-3-character monogram for a club with no crest.
 *
 * Multi-word names give initials ("Bayern Munich" -> "BM", "Paris Saint-Germain"
 * -> "PSG"); single words give their first two letters ("Lens" -> "LE").
 */
export function monogram(team) {
  const name = String(team || '').trim();
  if (!name) return '?';
  const words = name
    .split(/[\s'’-]+/)
    .filter((w) => w && !/^(fc|sc|sv|ac|as|rc|vfl|vfb|tsg|ogc|losc|estac|aj|ud|cf)$/i.test(w));
  if (words.length >= 2) {
    return words.slice(0, 3).map((w) => w[0]).join('').toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

function escapeAttr(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/**
 * Crest <img>, or a monogram <span> when the club isn't mapped.
 * Returns an HTML string — the vanilla frontend builds markup as strings.
 */
export function crestImg(team, size = 40, className = 'team-crest', league = '') {
  const url = getCrestUrl(team, league);
  if (!url) {
    return `<span class="${escapeAttr(className)} crest-fallback" aria-hidden="true">${escapeAttr(monogram(team))}</span>`;
  }
  return (
    `<img src="${escapeAttr(url)}" alt="${escapeAttr(team)}" class="${escapeAttr(className)}" ` +
    `width="${Number(size)}" height="${Number(size)}" loading="lazy" decoding="async">`
  );
}
