"use client";

import { useEffect, useMemo, useState } from "react";
import { useAccount } from "wagmi";
import Link from "next/link";
import { getMyPredictions, type PredictionRow } from "@/lib/supabase";
import { formatGen } from "@/lib/format";
import { LEAGUE_ORDER, leagueName, type LeagueCode } from "@/lib/config";
import { Crest } from "@/components/Crest";
import { LeagueBadge } from "@/components/LeagueBadge";

export default function MyPicksPage() {
  const { address, isConnected } = useAccount();
  const [picks, setPicks] = useState<PredictionRow[] | null>(null);

  useEffect(() => {
    if (!address) { setPicks([]); return; }
    getMyPredictions(address).then(setPicks).catch((e) => { console.error(e); setPicks([]); });
  }, [address]);

  // Headline stats, plus a per-league split so a two-competition season is
  // legible at a glance.
  const stats = useMemo(() => {
    const rows = picks || [];
    let staked = 0n, won = 0, lost = 0, pending = 0;
    const perLeague: Record<string, number> = { FL1: 0, BL1: 0 };
    for (const p of rows) {
      staked += BigInt(p.stake_wei || 0);
      const m = p.matches;
      if (m?.league) perLeague[m.league] = (perLeague[m.league] || 0) + 1;
      const isResolved = m?.status === "resolved" || m?.status === "finished";
      if (isResolved && m?.result === p.pick) won++;
      else if (isResolved && m?.result && m.result !== p.pick) lost++;
      else pending++;
    }
    return { total: rows.length, staked, won, lost, pending, perLeague };
  }, [picks]);

  if (!isConnected) {
    return (
      <section className="page" data-route="me">
        <header className="page-header">
          <p className="eyebrow">Your predictions</p>
          <h1 className="page-title">My picks</h1>
        </header>
        <div className="empty-state">Connect your wallet to see your prediction history.</div>
      </section>
    );
  }

  return (
    <section className="page" data-route="me">
      <header className="page-header">
        <p className="eyebrow">Your predictions</p>
        <h1 className="page-title">My picks</h1>
      </header>

      {picks === null ? (
        <div className="empty-state">Loading your picks…</div>
      ) : picks.length === 0 ? (
        <div className="empty-state">
          <p>You haven&apos;t made any predictions yet.</p>
          <p style={{ marginTop: "var(--sp-3)" }}>
            <Link href="/" className="link-accent">Browse matches →</Link>
          </p>
        </div>
      ) : (
        <>
          <div className="my-picks-stats">
            <div className="my-picks-stat">
              <div className="my-picks-stat-value">{stats.total}</div>
              <div className="my-picks-stat-label">Total picks</div>
            </div>
            <div className="my-picks-stat">
              <div className="my-picks-stat-value">{formatGen(stats.staked)}</div>
              <div className="my-picks-stat-label">GEN staked</div>
            </div>
            <div className="my-picks-stat">
              <div className="my-picks-stat-value pick-won">{stats.won}</div>
              <div className="my-picks-stat-label">Won</div>
            </div>
            <div className="my-picks-stat">
              <div className="my-picks-stat-value pick-lost">{stats.lost}</div>
              <div className="my-picks-stat-label">Lost</div>
            </div>
            <div className="my-picks-stat">
              <div className="my-picks-stat-value">{stats.pending}</div>
              <div className="my-picks-stat-label">Pending</div>
            </div>
          </div>

          <p className="split-stat" style={{ margin: "var(--sp-4) 0 var(--sp-6)" }}>
            {LEAGUE_ORDER.map((c) => (
              <span key={c} className="split-stat" style={{ marginRight: "var(--sp-4)" }}>
                <LeagueBadge league={c} /> <b>{stats.perLeague[c] || 0}</b>
              </span>
            ))}
          </p>

          <div className="my-picks-list">
            {picks.map((p) => <MyPickCard key={p.id ?? p.match_id} p={p} />)}
          </div>
        </>
      )}
    </section>
  );
}

function MyPickCard({ p }: { p: PredictionRow }) {
  const m = p.matches || {};
  const league = (m.league as LeagueCode | undefined) ?? undefined;
  const date = new Date((m.kickoff_ts || 0) * 1000);
  const dateLabel = date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const isResolved = m.status === "resolved" || m.status === "finished";
  const won = isResolved && m.result === p.pick;
  const lost = isResolved && m.result && m.result !== p.pick;
  const pickedTeam = p.pick === "home" ? m.home : p.pick === "away" ? m.away : "Draw";

  return (
    <Link href={`/match/${p.match_id}`} className="my-pick-card" data-league={league || ""}>
      <div className="my-pick-card-header">
        <span className="match-meta-left">
          <LeagueBadge league={league} />
          <span className="my-pick-stage">
            {m.matchday ? `Matchday ${m.matchday}` : leagueName(league)}
          </span>
        </span>
        <span className="my-pick-date">{dateLabel}</span>
      </div>
      <div className="my-pick-teams">
        <Crest team={m.home} league={league} size={40} className="my-pick-crest" />
        <span>{m.home || "?"}</span>
        <span className="my-pick-vs">vs</span>
        <Crest team={m.away} league={league} size={40} className="my-pick-crest" />
        <span>{m.away || "?"}</span>
      </div>
      <div className="my-pick-detail">
        <div>
          <div className="my-pick-label">Your pick</div>
          <div className="my-pick-value">{pickedTeam || "—"}</div>
        </div>
        <div>
          <div className="my-pick-label">Stake</div>
          <div className="my-pick-value">{formatGen(BigInt(p.stake_wei || 0))} GEN</div>
        </div>
        <div>
          {won ? <span className="pick-status pick-won">✓ Won</span>
            : lost ? <span className="pick-status pick-lost">Lost</span>
            : <span className="pick-status pick-pending">Pending</span>}
          {p.claimed && <span className="status-badge is-claimed">Claimed</span>}
          {p.refunded && <span className="status-badge is-claimed">Refunded</span>}
        </div>
      </div>
    </Link>
  );
}
