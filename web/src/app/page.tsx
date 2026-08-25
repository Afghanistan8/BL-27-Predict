"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { getMatches, getAIPredictionsMap, sb, type Match, type AIPrediction } from "@/lib/supabase";
import { MatchCard } from "@/components/MatchCard";
import { LEAGUE_ORDER, leagueName, type LeagueCode } from "@/lib/config";
import { formatGen } from "@/lib/format";

type Filter = "today" | "upcoming" | "live" | "finished" | "all";
type LeagueFilter = "ALL" | LeagueCode;

const FILTERS: { key: Filter; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "upcoming", label: "Upcoming" },
  { key: "live", label: "Live" },
  { key: "finished", label: "Finished" },
  { key: "all", label: "All" },
];

function filterByStatus(matches: Match[], filter: Filter): Match[] {
  const now = Math.floor(Date.now() / 1000);
  if (filter === "today") {
    const s = new Date(); s.setHours(0, 0, 0, 0);
    const e = new Date(); e.setHours(23, 59, 59, 999);
    return matches.filter((m) => m.kickoff_ts >= s.getTime() / 1000 && m.kickoff_ts <= e.getTime() / 1000);
  }
  if (filter === "upcoming") return matches.filter((m) => m.kickoff_ts > now && m.status === "scheduled");
  if (filter === "live") return matches.filter((m) => m.status === "live");
  if (filter === "finished") return matches.filter((m) => m.status === "finished" || m.status === "resolved");
  return matches;
}

const filterByLeague = (matches: Match[], league: LeagueFilter) =>
  league === "ALL" ? matches : matches.filter((m) => m.league === league);

/** Group by calendar day so a mixed two-league Saturday reads as one block. */
function groupByDay(matches: Match[]): [string, Match[]][] {
  const groups = new Map<string, Match[]>();
  for (const m of matches) {
    const key = new Date(m.kickoff_ts * 1000).toLocaleDateString(undefined, {
      weekday: "long", month: "long", day: "numeric",
    });
    const bucket = groups.get(key);
    if (bucket) bucket.push(m);
    else groups.set(key, [m]);
  }
  return [...groups.entries()];
}

export default function HomePage() {
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [ai, setAi] = useState<Record<string, AIPrediction>>({});
  const [predictionCount, setPredictionCount] = useState<number | null>(null);
  const [volume, setVolume] = useState<bigint | null>(null);
  const [filter, setFilter] = useState<Filter>("upcoming");
  const [league, setLeague] = useState<LeagueFilter>("ALL");

  // Restore the persisted league choice so a Bundesliga-only viewer stays there.
  useEffect(() => {
    const saved = localStorage.getItem("bl27-league") as LeagueFilter | null;
    if (saved === "ALL" || saved === "FL1" || saved === "BL1") setLeague(saved);
  }, []);

  useEffect(() => {
    getMatches().then(setMatches).catch((e) => { console.error(e); setMatches([]); });
    getAIPredictionsMap().then(setAi).catch(() => {});
    sb.from("predictions").select("*", { count: "exact", head: true })
      .then(({ count }) => setPredictionCount(count ?? 0));
    sb.from("pools").select("total_wei").then(({ data }) => {
      if (data) setVolume(data.reduce((acc, r) => acc + BigInt(r.total_wei || 0), 0n));
    });
  }, []);

  const scoped = useMemo(() => filterByLeague(matches || [], league), [matches, league]);
  const list = useMemo(() => filterByStatus(scoped, filter), [scoped, filter]);
  const groups = useMemo(() => groupByDay(list), [list]);

  const countFor = (code: LeagueCode) => (matches || []).filter((m) => m.league === code).length;

  const chooseLeague = (code: LeagueFilter) => {
    setLeague(code);
    localStorage.setItem("bl27-league", code);
  };

  const emptyMessage = () => {
    if (matches && matches.length === 0) {
      return "No markets are live yet — the 2026/27 Ligue 1 and Bundesliga seasons open in August 2026. Check back soon.";
    }
    if (scoped.length === 0 && league !== "ALL") {
      return `No ${leagueName(league)} markets are deployed yet.`;
    }
    const labels: Record<Filter, string> = {
      today: "today", upcoming: "upcoming", live: "live now", finished: "finished", all: "",
    };
    const scope = league === "ALL" ? "" : ` in ${leagueName(league)}`;
    return `No ${labels[filter]} matches${scope} to show right now.`;
  };

  return (
    <section className="page" data-route="home">
      <div className="hero">
        <p className="eyebrow">Pari-mutuel · settled on-chain · GenLayer Bradbury</p>
        <h1 className="hero-title">
          Predict every match of<br />
          <em>Ligue&nbsp;1 &amp; the Bundesliga</em>.
        </h1>
        <p className="hero-lead">
          Two leagues, one market. Stake GEN on home, draw, or away — winners split
          the pool, pro-rata. Final scores read on-chain by AI consensus from BBC
          Sport and ESPN. No oracle, no house cut.
        </p>
        <div className="hero-stats">
          <div className="stat">
            <span className="stat-value">{matches ? scoped.length : "—"}</span>
            <span className="stat-label">matches</span>
          </div>
          <div className="stat">
            <span className="stat-value">{predictionCount ?? "—"}</span>
            <span className="stat-label">predictions made</span>
          </div>
          <div className="stat">
            <span className="stat-value">{volume === null ? "—" : formatGen(volume, 0)}</span>
            <span className="stat-label">GEN staked</span>
          </div>
        </div>
      </div>

      <div className="match-controls">
        <div className="filter-group">
          <span className="filter-group-label">Show</span>
          <div className="filter-tabs">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                className={`filter-tab${filter === f.key ? " is-active" : ""}`}
                onClick={() => setFilter(f.key)}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
        <div className="filter-group">
          <span className="filter-group-label">League</span>
          <div className="filter-tabs">
            <button
              className={`filter-tab${league === "ALL" ? " is-active" : ""}`}
              data-league="ALL"
              onClick={() => chooseLeague("ALL")}
            >
              Both
            </button>
            {LEAGUE_ORDER.map((code) => (
              <button
                key={code}
                className={`filter-tab${league === code ? " is-active" : ""}`}
                data-league={code}
                onClick={() => chooseLeague(code)}
              >
                {leagueName(code)}
                {countFor(code) > 0 && <span className="filter-tab-count"> {countFor(code)}</span>}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="match-list">
        {matches === null ? (
          <div className="empty-state">Loading matches…</div>
        ) : list.length === 0 ? (
          <div className="empty-state">{emptyMessage()}</div>
        ) : groups.length <= 1 ? (
          list.map((m) => <MatchCard key={m.match_id} m={m} ai={ai[m.match_id]} />)
        ) : (
          // A Fragment, not a wrapper <div>: .match-list is a grid, so each
          // heading and card must be a DIRECT child or the whole group would
          // collapse into a single grid cell.
          groups.map(([day, rows]) => (
            <Fragment key={day}>
              <div className="match-group-head">
                <h2 className="match-group-title">{day}</h2>
                <span className="match-group-count">{rows.length} match{rows.length === 1 ? "" : "es"}</span>
              </div>
              {rows.map((m) => <MatchCard key={m.match_id} m={m} ai={ai[m.match_id]} />)}
            </Fragment>
          ))
        )}
      </div>
    </section>
  );
}
