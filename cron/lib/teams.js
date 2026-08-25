/* cron/lib/teams.js — club crest + id registry for BL'27 Predict.
 * Shared shape with frontend/lib/crests.data.js; keep the two in sync.
 *
 * Crest ids are football-data.org team ids; the badge URL is
 * `https://crests.football-data.org/<id>.png` — the same CDN the standings
 * pipeline mirrors, so badges match everywhere in the app.
 *
 * `bbc` is the label BBC Sport prints (what fixtures.json stores). `aliases`
 * are lowercase spellings seen on BBC / ESPN / football-data, so a lookup
 * succeeds whichever form a row happens to carry.
 *
 * Clubs absent here (a newly promoted side we never hand-mapped) fall back to a
 * monogram badge and a synthetic id. Run
 *   python generate_fixtures.py --write-crests
 * to rebuild this file authoritatively from live football-data.org payloads.
 */

export const CDN = 'https://crests.football-data.org';

export const TEAMS = [
  { id: 16, league: "BL1", bbc: "Augsburg", aliases: ["augsburg", "fc augsburg", "fca"] },
  { id: 3, league: "BL1", bbc: "Bayer 04 Leverkusen", aliases: ["b04", "bayer 04 leverkusen", "leverkusen"] },
  { id: 5, league: "BL1", bbc: "Bayern Munich", aliases: ["bayern", "bayern munich", "fc bayern münchen", "fcb"] },
  { id: 4, league: "BL1", bbc: "Borussia Dortmund", aliases: ["borussia dortmund", "bvb", "dortmund"] },
  { id: 18, league: "BL1", bbc: "Borussia M'gladbach", aliases: ["bmg", "borussia m'gladbach", "borussia mönchengladbach", "m'gladbach"] },
  { id: 19, league: "BL1", bbc: "Eintracht Frankfurt", aliases: ["eintracht frankfurt", "frankfurt", "sge"] },
  { id: 719, league: "BL1", bbc: "Elversberg", aliases: ["elv", "elversberg", "sv 07 elversberg"] },
  { id: 17, league: "BL1", bbc: "Freiburg", aliases: ["freiburg", "sc freiburg", "scf"] },
  { id: 7, league: "BL1", bbc: "Hamburger SV", aliases: ["hamburger sv", "hsv"] },
  { id: 2, league: "BL1", bbc: "Hoffenheim", aliases: ["hoffenheim", "tsg", "tsg 1899 hoffenheim"] },
  { id: 1, league: "BL1", bbc: "Koln", aliases: ["1. fc köln", "koe", "koln"] },
  { id: 15, league: "BL1", bbc: "Mainz 05", aliases: ["1. fsv mainz 05", "m05", "mainz", "mainz 05"] },
  { id: 29, league: "BL1", bbc: "Paderborn", aliases: ["paderborn", "sc paderborn", "sc paderborn 07", "scp"] },
  { id: 721, league: "BL1", bbc: "RB Leipzig", aliases: ["rb leipzig", "rbl"] },
  { id: 6, league: "BL1", bbc: "Schalke 04", aliases: ["fc schalke 04", "s04", "schalke", "schalke 04"] },
  { id: 10, league: "BL1", bbc: "Stuttgart", aliases: ["stuttgart", "vfb", "vfb stuttgart"] },
  { id: 28, league: "BL1", bbc: "Union Berlin", aliases: ["1. fc union berlin", "unb", "union berlin"] },
  { id: 12, league: "BL1", bbc: "Werder Bremen", aliases: ["bremen", "sv werder bremen", "svw", "werder bremen"] },
  { id: 532, league: "FL1", bbc: "Angers", aliases: ["ang", "angers", "angers sco"] },
  { id: 519, league: "FL1", bbc: "Auxerre", aliases: ["aj auxerre", "aja", "auxerre"] },
  { id: 512, league: "FL1", bbc: "Brest", aliases: ["bre", "brest", "stade brestois 29"] },
  { id: 533, league: "FL1", bbc: "Le Havre", aliases: ["hac", "le havre", "le havre ac"] },
  { id: 535, league: "FL1", bbc: "Le Mans", crest: "https://upload.wikimedia.org/wikipedia/en/5/57/Le_Mans_FC_logo.svg", aliases: ["le mans", "le mans fc", "lmf"] },
  { id: 546, league: "FL1", bbc: "Lens", aliases: ["lens", "racing club de lens", "rc lens", "rcl"] },
  { id: 521, league: "FL1", bbc: "Lille", aliases: ["lil", "lille", "lille osc"] },
  { id: 525, league: "FL1", bbc: "Lorient", aliases: ["fc lorient", "fcl", "lorient"] },
  { id: 516, league: "FL1", bbc: "Marseille", aliases: ["mar", "marseille", "olympique de marseille"] },
  { id: 548, league: "FL1", bbc: "Monaco", aliases: ["as monaco fc", "asm", "monaco"] },
  { id: 522, league: "FL1", bbc: "Nice", aliases: ["nic", "nice", "ogc nice"] },
  { id: 523, league: "FL1", bbc: "Olympique Lyonnais", aliases: ["lyo", "olympique lyon", "olympique lyonnais"] },
  { id: 1045, league: "FL1", bbc: "Paris FC", aliases: ["paris fc", "pfc"] },
  { id: 524, league: "FL1", bbc: "Paris Saint-Germain", aliases: ["paris saint-germain", "paris saint-germain fc", "psg"] },
  { id: 529, league: "FL1", bbc: "Rennes", aliases: ["ren", "rennes", "stade rennais", "stade rennais fc 1901"] },
  { id: 576, league: "FL1", bbc: "Strasbourg", aliases: ["rc ", "rc strasbourg alsace", "strasbourg"] },
  { id: 511, league: "FL1", bbc: "Toulouse", aliases: ["tou", "toulouse", "toulouse fc"] },
  { id: 531, league: "FL1", bbc: "Troyes", aliases: ["es troyes ac", "etr", "troyes"] },
];

/* ---------------- lookup helpers ---------------- */

/** Accent-stripped, lowercased key so 'Köln' and 'Koln' collide deliberately. */
export function nameKey(s) {
  return String(s || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const BY_NAME = new Map();
for (const t of TEAMS) {
  BY_NAME.set(nameKey(t.bbc), t);
  for (const a of t.aliases) BY_NAME.set(nameKey(a), t);
}

/**
 * Resolve a team name to its registry entry.
 *
 * `league` narrows the search when supplied, which matters because a bare
 * surname can exist in both countries. Exact alias match first; a loose
 * substring match only as a last resort, and only within one league.
 */
export function teamMeta(name, league) {
  const k = nameKey(name);
  if (!k) return null;
  const exact = BY_NAME.get(k);
  if (exact && (!league || exact.league === league)) return exact;
  const pool = league ? TEAMS.filter((t) => t.league === league) : TEAMS;
  for (const t of pool) {
    if (nameKey(t.bbc) === k) return t;
    if (t.aliases.some((a) => nameKey(a) === k)) return t;
  }
  // Loose containment, narrowed to one league so it can't cross borders.
  if (league) {
    for (const t of pool) {
      const tk = nameKey(t.bbc);
      if (tk.includes(k) || k.includes(tk)) return t;
    }
  }
  return null;
}

/**
 * Badge URL for a club, or '' when it isn't in the registry.
 *
 * Most clubs' badges live at `<CDN>/<football-data id>.png`, so the URL is
 * derived rather than stored. A few don't — football-data serves Le Mans's
 * badge from Wikipedia, and `<CDN>/535.png` is a 404 — so an entry may carry an
 * explicit `crest` that wins over the derived form.
 */
export function crestUrl(name, league) {
  const t = teamMeta(name, league);
  if (!t) return '';
  return t.crest || `${CDN}/${t.id}.png`;
}

/**
 * Stable synthetic id for a club we don't have mapped, so the standings table
 * still has a usable primary key. Namespaced per league (FL1 -> 900000+,
 * BL1 -> 910000+) so the two leagues can never collide on it.
 */
export function fallbackTeamId(league, position) {
  const base = league === 'BL1' ? 910000 : 900000;
  return base + Number(position || 0);
}
