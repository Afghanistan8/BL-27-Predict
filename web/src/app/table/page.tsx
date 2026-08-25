"use client";

import { useEffect, useMemo, useState } from "react";
import { getStandingsByLeague, type Standing } from "@/lib/supabase";
import { LEAGUES, LEAGUE_ORDER, leagueName, type LeagueCode } from "@/lib/config";
import { LeagueBadge } from "@/components/LeagueBadge";

type LeagueFilter = "ALL" | LeagueCode;

export default function TablePage() {
  const [byLeague, setByLeague] = useState<Record<string, Standing[]> | null>(null);
  const [league, setLeague] = useState<LeagueFilter>("ALL");

  useEffect(() => {
    getStandingsByLeague()
      .then(setByLeague)
      .catch((e) => { console.error(e); setByLeague({}); });
  }, []);

  // Only render a panel for a league that actually has rows, so a half-published
  // season shows one real table instead of one table and one empty shell.
  const codes = useMemo(() => {
    if (!byLeague) return [];
    return (league === "ALL" ? LEAGUE_ORDER : [league]).filter((c) => (byLeague[c] || []).length > 0);
  }, [byLeague, league]);

  return (
    <section className="page" data-route="table">
      <header className="page-header">
        <p className="eyebrow">2026/27 season</p>
        <h1 className="page-title">League tables</h1>
      </header>

      <div className="match-controls">
        <div className="filter-group">
          <span className="filter-group-label">League</span>
          <div className="filter-tabs">
            <button
              className={`filter-tab${league === "ALL" ? " is-active" : ""}`}
              data-league="ALL"
              onClick={() => setLeague("ALL")}
            >
              Both
            </button>
            {LEAGUE_ORDER.map((code) => (
              <button
                key={code}
                className={`filter-tab${league === code ? " is-active" : ""}`}
                data-league={code}
                onClick={() => setLeague(code)}
              >
                {leagueName(code)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {byLeague === null ? (
        <div className="empty-state">Loading tables…</div>
      ) : codes.length === 0 ? (
        <div className="empty-state">
          No tables published yet — the 2026/27 seasons open in August 2026. The
          standings cron mirrors BBC Sport every few hours.
        </div>
      ) : (
        <div className="standings-grid">
          {codes.map((code) => (
            <StandingsPanel key={code} code={code} rows={byLeague[code]} />
          ))}
        </div>
      )}
    </section>
  );
}

function StandingsPanel({ code, rows }: { code: LeagueCode; rows: Standing[] }) {
  return (
    <section className="standings-panel" data-league={code}>
      <header className="standings-panel-head">
        <LeagueBadge league={code} />
        <h2 className="standings-panel-title">{LEAGUES[code].longName}</h2>
      </header>
      <div className="standings-wrap">
        <table className="standings-table">
          <thead>
            <tr>
              <th className="col-pos">#</th>
              <th className="col-team">Club</th>
              <th className="col-num" title="Played">P</th>
              <th className="col-num" title="Won">W</th>
              <th className="col-num" title="Drawn">D</th>
              <th className="col-num" title="Lost">L</th>
              <th className="col-num" title="Goals For">GF</th>
              <th className="col-num" title="Goals Against">GA</th>
              <th className="col-num" title="Goal Difference">GD</th>
              <th className="col-pts" title="Points">Pts</th>
              <th className="col-form" title="Last 5">Form</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => <StandingsRow key={`${r.league}-${r.team_id}`} r={r} />)}
          </tbody>
        </table>
      </div>
      <p className="standings-foot">Via BBC Sport · Updated every ~3 hours</p>
    </section>
  );
}

function StandingsRow({ r }: { r: Standing }) {
  const gd = r.goal_difference >= 0 ? `+${r.goal_difference}` : `${r.goal_difference}`;
  const form = (r.form || "")
    .split(",")
    .map((f) => f.trim().toUpperCase())
    .filter((f) => f === "W" || f === "D" || f === "L")   // ignore any junk/legacy data
    .slice(-5);

  return (
    <tr>
      <td className="col-pos">{r.position}</td>
      <td className="col-team">
        <div className="team-cell">
          {r.crest && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={r.crest} alt={r.team} className="standings-crest" width={20} height={20} loading="lazy" />
          )}
          <span className="standings-name">{r.team}</span>
          <span className="standings-short">{r.short_name || ""}</span>
        </div>
      </td>
      <td className="col-num">{r.played}</td>
      <td className="col-num">{r.won}</td>
      <td className="col-num">{r.draw}</td>
      <td className="col-num">{r.lost}</td>
      <td className="col-num">{r.goals_for}</td>
      <td className="col-num">{r.goals_against}</td>
      <td className={`col-num ${r.goal_difference > 0 ? "gd-pos" : r.goal_difference < 0 ? "gd-neg" : ""}`}>{gd}</td>
      <td className="col-pts">{r.points}</td>
      <td className="col-form">
        <div className="form-cell">
          {form.map((f, i) => (
            <span
              key={i}
              className={`form-dot ${f === "W" ? "form-w" : f === "L" ? "form-l" : "form-d"}`}
              title={f === "W" ? "Win" : f === "L" ? "Loss" : "Draw"}
            >
              {f}
            </span>
          ))}
        </div>
      </td>
    </tr>
  );
}
