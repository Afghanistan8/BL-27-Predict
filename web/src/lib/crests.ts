/* Ligue 1 + Bundesliga club crest lookup for the Next.js build.
 *
 * Mirrors frontend/lib/crests.data.js and cron/lib/teams.js — same ids, same
 * aliases, same league scoping — so a badge is identical in every surface of the
 * app. Crest URLs come from football-data.org's CDN, keyed by team id.
 *
 * Lookups take an optional league because a bare surname can plausibly exist in
 * both countries; passing it stops a French club ever borrowing a German badge.
 *
 * Clubs not listed render a monogram fallback. Run
 *   python generate_fixtures.py --write-crests
 * to rebuild the JS registries from live API data, then mirror any additions
 * here.
 */

import type { LeagueCode } from "@/lib/config";

export const CDN = "https://crests.football-data.org";

type Team = { id: number; league: LeagueCode; bbc: string; aliases: string[]; crest?: string };

export const TEAMS: Team[] = [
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

/** Accent-stripped, lowercased key so 'Köln' and 'Koln' collide deliberately. */
export function nameKey(s?: string | null): string {
  return String(s ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const BY_NAME = new Map<string, Team>();
for (const t of TEAMS) {
  BY_NAME.set(nameKey(t.bbc), t);
  for (const a of t.aliases) BY_NAME.set(nameKey(a), t);
}

export function teamMeta(name?: string | null, league?: string | null): Team | null {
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

export function getCrestUrl(team?: string | null, league?: string | null): string {
  const meta = teamMeta(team, league);
  if (!meta) return "";
  // Most badges are <CDN>/<id>.png; a few clubs pin an explicit URL because
  // football-data serves their badge elsewhere (see crests.data.js).
  return meta.crest || `${CDN}/${meta.id}.png`;
}

/**
 * Up-to-3-character monogram for a club with no crest.
 * "Bayern Munich" -> "BM", "Paris Saint-Germain" -> "PSG", "Lens" -> "LE".
 */
export function monogram(team?: string | null): string {
  const name = String(team ?? "").trim();
  if (!name) return "?";
  const words = name
    .split(/[\s'’-]+/)
    .filter((w) => w && !/^(fc|sc|sv|ac|as|rc|vfl|vfb|tsg|ogc|losc|estac|aj|ud|cf)$/i.test(w));
  if (words.length >= 2) return words.slice(0, 3).map((w) => w[0]).join("").toUpperCase();
  return name.slice(0, 2).toUpperCase();
}
