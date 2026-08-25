"""
Generate fixtures.json for BL'27 Predict — the 2026/27 French Ligue 1 (FL1)
and German Bundesliga (BL1) seasons, combined into ONE fixture list.

Pulls live data from football-data.org so team names, kickoff times and fixture
IDs are always accurate. Uses the FOOTBALL_DATA_API_KEY env var.

Competition codes:
    FL1 — French Ligue 1
    BL1 — German Bundesliga

match_id format:   <league>_2027_md<NN>_<SS>
                   e.g. "fl1_2027_md01_03", "bl1_2027_md07_09"

Run:
    python generate_fixtures.py                       # matchdays 1-10, both leagues
    python generate_fixtures.py --matchdays 1-5       # a range
    python generate_fixtures.py --matchdays 3,7,11    # an explicit list
    python generate_fixtures.py --all                 # the full 34-matchday season
    python generate_fixtures.py --league FL1          # one league only
    python generate_fixtures.py --dry                 # print, don't write
    python generate_fixtures.py --write-crests        # ALSO regenerate the
                                                      # club-crest registry from
                                                      # the live API payloads

Side outputs:
    fixtures.json               the fixture list the deploy script reads
    teams.json                  every club seen, with football-data id + crest
    frontend/lib/crests.data.js  (only with --write-crests) — authoritative crest
    cron/lib/teams.js            registry for the UI and the standings scraper,
                                 so a club we never hand-mapped (a newly promoted
                                 side) still gets its real badge
"""

import datetime as _dt
import json
import os
import sys
import unicodedata
import urllib.request

API_KEY = os.environ.get("FOOTBALL_DATA_API_KEY", "")
if not API_KEY:
    sys.exit("FOOTBALL_DATA_API_KEY not set")

# ---------------------------------------------------------------- config

# Pin the season we're deploying markets for. football-data.org's
# `currentSeason` for FL1/BL1 points to 2026/27 through mid-2027, so for now
# this matches the endpoint's implicit default. Pinning it explicitly is
# defensive: once the season ends the API rolls forward to 2027/28, and without
# ?season=2026 any late re-run would fetch the WRONG season and mint wildly
# mis-dated markets.
SEASON = 2026

# Base of the football-data crest CDN — badge URLs are normally <base>/<id>.png.
CDN_BASE = "https://crests.football-data.org"

# Both leagues run 18 clubs / 9 matches per matchday / 34 matchdays in 2026/27.
LEAGUES = {
    "FL1": {"name": "French Ligue 1",   "matches_per_md": 9, "matchdays": 34},
    "BL1": {"name": "German Bundesliga", "matches_per_md": 9, "matchdays": 34},
}

DEFAULT_MATCHDAYS = range(1, 11)   # 1-10 inclusive

# Plausible calendar window for the 2026/27 European season. Any kickoff outside
# this range is a strong signal something is wrong (API returned a different
# season, timezone bug, …) and the script refuses to write fixtures.json.
_SEASON_MIN_TS = int(_dt.datetime(2026, 7, 1,  tzinfo=_dt.timezone.utc).timestamp())
_SEASON_MAX_TS = int(_dt.datetime(2027, 6, 30, tzinfo=_dt.timezone.utc).timestamp())


# ---------------------------------------------------------------- name maps
#
# football-data.org name/shortName/tla -> the name BBC Sport prints.
#
# BBC generally uses the short popular / anglicised label ("Marseille",
# "Bayern Munich", "Borussia M'gladbach"). Only the clubs whose BBC label
# differs from football-data's shortName strictly NEED an entry, but extra
# variants (official names, accented forms, TLAs, common English shorthands
# seen on BBC / ESPN score pages) are included so a source-side rename never
# silently degrades team-name normalisation.
#
# Lookup is accent- and case-insensitive (see `_key`), so "Köln" / "Koln" /
# "KOLN" all resolve to the same entry.

BBC_NAME_FL1 = {
    # --- Paris. The two Paris clubs are DIFFERENT — never collapse them.
    "Paris Saint-Germain FC":       "Paris Saint-Germain",
    "Paris Saint-Germain":          "Paris Saint-Germain",
    "Paris SG":                     "Paris Saint-Germain",
    "PSG":                          "Paris Saint-Germain",
    "Paris FC":                     "Paris FC",
    "PFC":                          "Paris FC",
    # --- Marseille
    "Olympique de Marseille":       "Marseille",
    "Olympique Marseille":          "Marseille",
    "Marseille":                    "Marseille",
    "OM":                           "Marseille",
    # --- Lyon
    "Olympique Lyonnais":           "Olympique Lyonnais",
    "Lyon":                         "Olympique Lyonnais",
    "OL":                           "Olympique Lyonnais",
    # --- Monaco
    "AS Monaco FC":                 "Monaco",
    "AS Monaco":                    "Monaco",
    "Monaco":                       "Monaco",
    "ASM":                          "Monaco",
    # --- Lille
    "Lille OSC":                    "Lille",
    "LOSC Lille":                   "Lille",
    "Lille":                        "Lille",
    "LIL":                          "Lille",
    # --- Rennes
    "Stade Rennais FC 1901":        "Rennes",
    "Stade Rennais":                "Rennes",
    "Rennes":                       "Rennes",
    "SRE":                          "Rennes",
    # --- Nice
    "OGC Nice":                     "Nice",
    "Nice":                         "Nice",
    "NIC":                          "Nice",
    # --- Lens
    "RC Lens":                      "Lens",
    "Racing Club de Lens":          "Lens",
    "Lens":                         "Lens",
    "RCL":                          "Lens",
    # --- Brest
    "Stade Brestois 29":            "Brest",
    "Stade Brestois":               "Brest",
    "Brest":                        "Brest",
    "SB2":                          "Brest",
    # --- Reims
    "Stade de Reims":               "Reims",
    "Reims":                        "Reims",
    "SDR":                          "Reims",
    # --- Toulouse
    "Toulouse FC":                  "Toulouse",
    "Toulouse":                     "Toulouse",
    "TFC":                          "Toulouse",
    # --- Nantes
    "FC Nantes":                    "Nantes",
    "Nantes":                       "Nantes",
    "FCN":                          "Nantes",
    # --- Strasbourg
    "RC Strasbourg Alsace":         "Strasbourg",
    "RC Strasbourg":                "Strasbourg",
    "Racing Strasbourg":            "Strasbourg",
    "Strasbourg":                   "Strasbourg",
    "RCS":                          "Strasbourg",
    # --- Auxerre
    "AJ Auxerre":                   "Auxerre",
    "Auxerre":                      "Auxerre",
    "AJA":                          "Auxerre",
    # --- Angers
    "Angers SCO":                   "Angers",
    "Angers":                       "Angers",
    "SCO":                          "Angers",
    # --- Le Havre / Le Mans (two different clubs)
    "Le Havre AC":                  "Le Havre",
    "Le Havre":                     "Le Havre",
    "HAC":                          "Le Havre",
    "Le Mans FC":                   "Le Mans",
    "Le Mans":                      "Le Mans",
    "LMFC":                         "Le Mans",
    # --- Lorient
    "FC Lorient":                   "Lorient",
    "Lorient":                      "Lorient",
    "FCL":                          "Lorient",
    # --- Troyes
    "ESTAC Troyes":                 "Troyes",
    "Troyes AC":                    "Troyes",
    "Troyes":                       "Troyes",
    "EST":                          "Troyes",
    # --- Metz
    "FC Metz":                      "Metz",
    "Metz":                         "Metz",
    "FCM":                          "Metz",
    # --- Saint-Etienne
    "AS Saint-Étienne":             "Saint-Etienne",
    "AS Saint-Etienne":             "Saint-Etienne",
    "Saint-Étienne":                "Saint-Etienne",
    "Saint-Etienne":                "Saint-Etienne",
    "ASSE":                         "Saint-Etienne",
    # --- Montpellier
    "Montpellier HSC":              "Montpellier",
    "Montpellier":                  "Montpellier",
    "MHSC":                         "Montpellier",
    # --- others that may appear after promotion
    "Girondins de Bordeaux":        "Bordeaux",
    "Bordeaux":                     "Bordeaux",
    "Clermont Foot 63":             "Clermont",
    "Clermont Foot":                "Clermont",
    "Clermont":                     "Clermont",
    "AC Ajaccio":                   "Ajaccio",
    "Ajaccio":                      "Ajaccio",
    "SC Bastia":                    "Bastia",
    "Bastia":                       "Bastia",
    "En Avant Guingamp":            "Guingamp",
    "Guingamp":                     "Guingamp",
    "Red Star FC":                  "Red Star",
    "Nîmes Olympique":              "Nimes",
    "Nimes":                        "Nimes",
    "Amiens SC":                    "Amiens",
    "Amiens":                       "Amiens",
    "Stade Malherbe Caen":          "Caen",
    "Caen":                         "Caen",
    "Grenoble Foot 38":             "Grenoble",
    "Grenoble":                     "Grenoble",
    "Rodez AF":                     "Rodez",
    "Rodez":                        "Rodez",
    "Stade Lavallois":              "Laval",
    "Laval":                        "Laval",
    "Pau FC":                       "Pau",
    "Pau":                          "Pau",
    "USL Dunkerque":                "Dunkerque",
    "Dunkerque":                    "Dunkerque",
    "FC Annecy":                    "Annecy",
    "Annecy":                       "Annecy",
    "FC Martigues":                 "Martigues",
    "Martigues":                    "Martigues",
}

BBC_NAME_BL1 = {
    # --- Bayern
    "FC Bayern München":            "Bayern Munich",
    "FC Bayern Munchen":            "Bayern Munich",
    "Bayern München":               "Bayern Munich",
    "Bayern Munich":                "Bayern Munich",
    "Bayern":                       "Bayern Munich",
    "FCB":                          "Bayern Munich",
    # --- Dortmund / Gladbach (both "Borussia" — keep distinct)
    "Borussia Dortmund":            "Borussia Dortmund",
    "Dortmund":                     "Borussia Dortmund",
    "BVB":                          "Borussia Dortmund",
    "Borussia Mönchengladbach":     "Borussia M'gladbach",
    "Borussia Monchengladbach":     "Borussia M'gladbach",
    "Bor. Mönchengladbach":         "Borussia M'gladbach",
    "M'gladbach":                   "Borussia M'gladbach",
    "Mönchengladbach":              "Borussia M'gladbach",
    "Gladbach":                     "Borussia M'gladbach",
    "BMG":                          "Borussia M'gladbach",
    # --- Leipzig
    "RB Leipzig":                   "RB Leipzig",
    "RasenBallsport Leipzig":       "RB Leipzig",
    "Leipzig":                      "RB Leipzig",
    "RBL":                          "RB Leipzig",
    # --- Leverkusen
    "Bayer 04 Leverkusen":          "Bayer 04 Leverkusen",
    "Bayer Leverkusen":             "Bayer 04 Leverkusen",
    "Leverkusen":                   "Bayer 04 Leverkusen",
    "B04":                          "Bayer 04 Leverkusen",
    # --- Frankfurt
    "Eintracht Frankfurt":          "Eintracht Frankfurt",
    "SG Eintracht Frankfurt":       "Eintracht Frankfurt",
    "Frankfurt":                    "Eintracht Frankfurt",
    "SGE":                          "Eintracht Frankfurt",
    # --- Stuttgart
    "VfB Stuttgart":                "Stuttgart",
    "Stuttgart":                    "Stuttgart",
    "VFB":                          "Stuttgart",
    # --- Freiburg
    "Sport-Club Freiburg":          "Freiburg",
    "SC Freiburg":                  "Freiburg",
    "Freiburg":                     "Freiburg",
    "SCF":                          "Freiburg",
    # --- Hoffenheim
    "TSG 1899 Hoffenheim":          "Hoffenheim",
    "TSG Hoffenheim":               "Hoffenheim",
    "1899 Hoffenheim":              "Hoffenheim",
    "Hoffenheim":                   "Hoffenheim",
    "TSG":                          "Hoffenheim",
    # --- Werder
    "SV Werder Bremen":             "Werder Bremen",
    "Werder Bremen":                "Werder Bremen",
    "Werder":                       "Werder Bremen",
    "Bremen":                       "Werder Bremen",
    "SVW":                          "Werder Bremen",
    # --- Augsburg
    "FC Augsburg":                  "Augsburg",
    "Augsburg":                     "Augsburg",
    "FCA":                          "Augsburg",
    # --- Wolfsburg
    "VfL Wolfsburg":                "Wolfsburg",
    "Wolfsburg":                    "Wolfsburg",
    "WOB":                          "Wolfsburg",
    # --- Mainz
    "1. FSV Mainz 05":              "Mainz 05",
    "FSV Mainz 05":                 "Mainz 05",
    "Mainz 05":                     "Mainz 05",
    "Mainz":                        "Mainz 05",
    "M05":                          "Mainz 05",
    # --- Berlin (two different clubs)
    "1. FC Union Berlin":           "Union Berlin",
    "Union Berlin":                 "Union Berlin",
    "Union":                        "Union Berlin",
    "FCU":                          "Union Berlin",
    "Hertha BSC":                   "Hertha BSC",
    "Hertha Berlin":                "Hertha BSC",
    "Hertha":                       "Hertha BSC",
    "BSC":                          "Hertha BSC",
    # --- St. Pauli
    "FC St. Pauli 1910":            "St Pauli",
    "FC St. Pauli":                 "St Pauli",
    "St. Pauli":                    "St Pauli",
    "St Pauli":                     "St Pauli",
    "STP":                          "St Pauli",
    # --- Heidenheim
    "1. FC Heidenheim 1846":        "Heidenheim",
    "1. FC Heidenheim":             "Heidenheim",
    "Heidenheim":                   "Heidenheim",
    "HDH":                          "Heidenheim",
    # --- Hamburg
    "Hamburger SV":                 "Hamburger SV",
    "Hamburg":                      "Hamburger SV",
    "HSV":                          "Hamburger SV",
    # --- Köln
    "1. FC Köln":                   "Koln",
    "1. FC Koln":                   "Koln",
    "FC Köln":                      "Koln",
    "Köln":                         "Koln",
    "Koln":                         "Koln",
    "Cologne":                      "Koln",
    "KOE":                          "Koln",
    # --- Schalke
    "FC Schalke 04":                "Schalke 04",
    "Schalke 04":                   "Schalke 04",
    "Schalke":                      "Schalke 04",
    "S04":                          "Schalke 04",
    # --- Paderborn
    "SC Paderborn 07":              "Paderborn",
    "SC Paderborn":                 "Paderborn",
    "Paderborn":                    "Paderborn",
    "SCP":                          "Paderborn",
    # --- Elversberg
    "SV 07 Elversberg":             "Elversberg",
    "SV Elversberg":                "Elversberg",
    "Elversberg":                   "Elversberg",
    "SVE":                          "Elversberg",
    # --- others that may appear after promotion
    "VfL Bochum 1848":              "Bochum",
    "VfL Bochum":                   "Bochum",
    "Bochum":                       "Bochum",
    "1. FC Kaiserslautern":         "Kaiserslautern",
    "Kaiserslautern":               "Kaiserslautern",
    "Fortuna Düsseldorf":           "Fortuna Dusseldorf",
    "Fortuna Dusseldorf":           "Fortuna Dusseldorf",
    "Düsseldorf":                   "Fortuna Dusseldorf",
    "Holstein Kiel":                "Holstein Kiel",
    "KSV Holstein":                 "Holstein Kiel",
    "Kiel":                         "Holstein Kiel",
    "1. FC Nürnberg":               "Nurnberg",
    "1. FC Nurnberg":               "Nurnberg",
    "Nürnberg":                     "Nurnberg",
    "Nurnberg":                     "Nurnberg",
    "Hannover 96":                  "Hannover 96",
    "Hannover":                     "Hannover 96",
    "SV Darmstadt 98":              "Darmstadt",
    "Darmstadt 98":                 "Darmstadt",
    "Darmstadt":                    "Darmstadt",
    "Karlsruher SC":                "Karlsruher SC",
    "Karlsruhe":                    "Karlsruher SC",
    "Eintracht Braunschweig":       "Braunschweig",
    "Braunschweig":                 "Braunschweig",
    "FC Hansa Rostock":             "Hansa Rostock",
    "Hansa Rostock":                "Hansa Rostock",
    "Rostock":                      "Hansa Rostock",
    "SG Dynamo Dresden":            "Dynamo Dresden",
    "Dynamo Dresden":               "Dynamo Dresden",
    "Dresden":                      "Dynamo Dresden",
    "DSC Arminia Bielefeld":        "Arminia Bielefeld",
    "Arminia Bielefeld":            "Arminia Bielefeld",
    "Bielefeld":                    "Arminia Bielefeld",
    "SpVgg Greuther Fürth":         "Greuther Furth",
    "Greuther Fürth":               "Greuther Furth",
    "Greuther Furth":               "Greuther Furth",
    "1. FC Magdeburg":              "Magdeburg",
    "Magdeburg":                    "Magdeburg",
    "SC Preußen Münster":           "Preussen Munster",
    "Preußen Münster":              "Preussen Munster",
    "Preussen Munster":             "Preussen Munster",
}

BBC_NAME = {"FL1": BBC_NAME_FL1, "BL1": BBC_NAME_BL1}


def _key(s: str) -> str:
    """Accent-stripped, case-folded lookup key ('Köln' -> 'koln')."""
    nfkd = unicodedata.normalize("NFKD", str(s or ""))
    stripped = "".join(ch for ch in nfkd if not unicodedata.combining(ch))
    return stripped.strip().lower()


_BBC_INDEX = {
    league: {_key(k): v for k, v in table.items()}
    for league, table in BBC_NAME.items()
}


def bbc_name(team: dict, league: str) -> str:
    """
    Resolve a football-data team object to the name BBC Sport prints.

    Tries shortName, then the official name, then the TLA — first hit wins.
    Falls back to shortName (or name) unchanged, so an unmapped club still
    produces a usable, non-empty label instead of silently dropping out.
    """
    index = _BBC_INDEX.get(league, {})
    for candidate in (team.get("shortName"), team.get("name"), team.get("tla")):
        if not candidate:
            continue
        hit = index.get(_key(candidate))
        if hit:
            return hit
    return team.get("shortName") or team.get("name") or ""


# ---------------------------------------------------------------- fetching

def fetch_matchday(league: str, md: int) -> list:
    url = (
        f"https://api.football-data.org/v4/competitions/{league}/matches"
        f"?matchday={md}&season={SEASON}"
    )
    req = urllib.request.Request(url, headers={"X-Auth-Token": API_KEY})
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read())["matches"]


# ---------------------------------------------------------------- CLI

def parse_matchdays(argv) -> list:
    if "--all" in argv:
        return list(range(1, 35))
    if "--matchdays" in argv:
        raw = argv[argv.index("--matchdays") + 1]
        out = []
        for part in raw.split(","):
            part = part.strip()
            if "-" in part:
                lo, hi = part.split("-", 1)
                out.extend(range(int(lo), int(hi) + 1))
            elif part:
                out.append(int(part))
        return sorted(set(out))
    return list(DEFAULT_MATCHDAYS)


def parse_leagues(argv) -> list:
    if "--league" in argv:
        code = argv[argv.index("--league") + 1].strip().upper()
        if code not in LEAGUES:
            sys.exit(f"unknown league '{code}' (expected FL1 or BL1)")
        return [code]
    return ["FL1", "BL1"]


# ---------------------------------------------------------------- main

def main():
    argv = sys.argv[1:]
    dry = "--dry" in argv
    write_crests = "--write-crests" in argv
    matchdays = parse_matchdays(argv)
    leagues = parse_leagues(argv)

    print(f"Leagues:   {', '.join(leagues)}")
    print(f"Matchdays: {matchdays[0]}-{matchdays[-1]} ({len(matchdays)} total)")
    print(f"Season:    {SEASON}/{SEASON + 1}\n")

    fixtures = []
    teams = {}          # (league, team_id) -> team record
    per_league_count = {code: 0 for code in leagues}

    for league in leagues:
        for md in matchdays:
            print(f"[{league}] matchday {md}…", end=" ", flush=True)
            try:
                matches = fetch_matchday(league, md)
            except Exception as exc:                     # noqa: BLE001
                print(f"FAILED ({exc})")
                sys.exit(
                    f"REFUSING TO WRITE: could not fetch {league} matchday {md}. "
                    "Check FOOTBALL_DATA_API_KEY and your rate limit, then re-run."
                )
            print(f"{len(matches)} matches")

            seq = 0
            for m in sorted(matches, key=lambda x: (x["utcDate"], x["id"])):
                seq += 1
                match_id = f"{league.lower()}_2027_md{md:02d}_{seq:02d}"
                kickoff_ts = int(
                    _dt.datetime.fromisoformat(
                        m["utcDate"].replace("Z", "+00:00")
                    ).timestamp()
                )
                home, away = m["homeTeam"], m["awayTeam"]

                for t in (home, away):
                    if t.get("id"):
                        teams[(league, t["id"])] = {
                            "team_id":   t["id"],
                            "league":    league,
                            "name":      t.get("name") or "",
                            "short_name": t.get("shortName") or "",
                            "tla":       t.get("tla") or "",
                            "bbc_name":  bbc_name(t, league),
                            "crest":     t.get("crest") or "",
                        }

                fixtures.append({
                    "match_id":          match_id,
                    "league":            league,
                    "external_match_id": m["id"],
                    "home":              bbc_name(home, league),
                    "away":              bbc_name(away, league),
                    "home_full":         home.get("name") or "",
                    "away_full":         away.get("name") or "",
                    "kickoff_ts":        kickoff_ts,
                    "matchday":          md,
                })
                per_league_count[league] += 1

    # ------------- Sanity checks (fail hard rather than write bad data) ------
    if not fixtures:
        sys.exit("REFUSING TO WRITE: no fixtures returned")

    ids = {f["match_id"] for f in fixtures}
    if len(ids) != len(fixtures):
        sys.exit("REFUSING TO WRITE: duplicate match_id")

    ext_ids = {f["external_match_id"] for f in fixtures}
    if len(ext_ids) != len(fixtures):
        sys.exit("REFUSING TO WRITE: duplicate external_match_id")

    # Expected count per league — a short matchday means the API returned a
    # partial or different season.
    for league in leagues:
        expected = LEAGUES[league]["matches_per_md"] * len(matchdays)
        got = per_league_count[league]
        if got != expected:
            print(
                f"  ! {league}: expected {expected} matches, got {got} "
                "(league size may have changed — verify before deploying)"
            )

    # Season-window check: every kickoff MUST fall inside the 2026/27 window.
    bad = [
        (f["match_id"], f["kickoff_ts"])
        for f in fixtures
        if not (_SEASON_MIN_TS <= f["kickoff_ts"] <= _SEASON_MAX_TS)
    ]
    if bad:
        lo = _dt.datetime.fromtimestamp(_SEASON_MIN_TS, tz=_dt.timezone.utc).date()
        hi = _dt.datetime.fromtimestamp(_SEASON_MAX_TS, tz=_dt.timezone.utc).date()
        sys.exit(
            f"REFUSING TO WRITE: {len(bad)} kickoff(s) outside the {lo}..{hi} "
            f"window. First offender: {bad[0]}"
        )

    # Every home/away name must have survived normalisation as a non-empty
    # string (defensive: catches an API schema change).
    for f in fixtures:
        if not f["home"] or not f["away"]:
            sys.exit(f"empty team name on {f['match_id']}: {f}")
        if f["home"] == f["away"]:
            sys.exit(f"home == away on {f['match_id']}: {f['home']}")

    fixtures.sort(key=lambda f: (f["kickoff_ts"], f["match_id"]))
    team_list = sorted(teams.values(), key=lambda t: (t["league"], t["bbc_name"]))

    if dry:
        print(json.dumps(fixtures, indent=2, ensure_ascii=False))
        return

    with open("fixtures.json", "w", encoding="utf-8") as fh:
        json.dump(fixtures, fh, indent=2, ensure_ascii=False)
    with open("teams.json", "w", encoding="utf-8") as fh:
        json.dump(team_list, fh, indent=2, ensure_ascii=False)

    if write_crests:
        write_crest_module(team_list)

    print(f"\nOK fixtures.json written — {len(fixtures)} matches")
    for league in leagues:
        print(f"   {league}: {per_league_count[league]}")
    print(f"OK teams.json written — {len(team_list)} clubs")
    first, last = fixtures[0], fixtures[-1]
    fmt = lambda ts: _dt.datetime.fromtimestamp(ts, tz=_dt.timezone.utc).isoformat()
    print(f"  First kickoff: {fmt(first['kickoff_ts'])}  ({first['match_id']})")
    print(f"  Last kickoff:  {fmt(last['kickoff_ts'])}  ({last['match_id']})")


def write_crest_module(team_list: list) -> None:
    """
    Regenerate the club-crest registry from the live API, in BOTH places that
    need it: frontend/lib/crests.data.js (browser) and cron/lib/teams.js
    (serverless). They are byte-identical apart from the header comment and the
    lookup helpers, which are appended verbatim from the existing file — so a
    regeneration only ever replaces the DATA, never the code around it.

    The committed files are a hand-curated best effort; running this makes them
    authoritative (the correct crest for every club actually in the season,
    including newly promoted ones we never hand-mapped).
    """
    rows = []
    for t in sorted(team_list, key=lambda x: (x["league"], x["bbc_name"])):
        crest = t.get("crest") or ""
        # football-data serves crests as <cdn>/<team_id>.png — keep only the id
        # so the module stays consistent with the hand-written form.
        aliases = sorted({
            a.lower()
            for a in (t["bbc_name"], t["name"], t["short_name"], t["tla"])
            if a
        })
        # Most badges live at <cdn>/<id>.png, so the URL is derived rather than
        # stored. A few don't (football-data serves Le Mans's badge from
        # Wikipedia, and <cdn>/535.png is a 404) — emit an explicit `crest` for
        # those so a regeneration never reintroduces a broken image.
        derived = f"{CDN_BASE}/{t['team_id']}.png"
        override = ""
        if crest and crest != derived:
            override = " crest: %s," % json.dumps(crest, ensure_ascii=False)
            print(f"  · {t['bbc_name']}: badge not on the CDN, pinning {crest}")

        rows.append(
            "  { id: %d, league: %s, bbc: %s,%s aliases: %s },"
            % (
                t["team_id"],
                json.dumps(t["league"]),
                json.dumps(t["bbc_name"], ensure_ascii=False),
                override,
                json.dumps(aliases, ensure_ascii=False),
            )
        )

    nl = "\n"
    data_block = "export const TEAMS = [" + nl + nl.join(rows) + nl + "];" + nl

    for path, header in (
        (os.path.join("frontend", "lib", "crests.data.js"),
         "frontend/lib/crests.data.js"),
        (os.path.join("cron", "lib", "teams.js"),
         "cron/lib/teams.js"),
    ):
        if not os.path.exists(path):
            print(f"  ! {path} missing — skipped (create it from the repo first)")
            continue
        old = open(path, encoding="utf-8").read()
        try:
            pre = old[: old.index("export const TEAMS = [")]
            post = old[old.index("/* ---------------- lookup helpers"):]
        except ValueError:
            print(f"  ! {path}: unexpected shape, not regenerating")
            continue
        with open(path, "w", encoding="utf-8", newline=nl) as fh:
            fh.write(pre + data_block + nl + post)
        print(f"OK {header} regenerated — {len(rows)} clubs")


if __name__ == "__main__":
    main()
