import { LEAGUES, type LeagueCode } from "@/lib/config";

/**
 * The pill that says which competition a fixture belongs to.
 *
 * With two leagues interleaved in one list this is the primary orientation cue,
 * so it appears on every match card, pick card, and match-detail header. Colour
 * comes from the --fl1 / --bl1 tokens in globals.css.
 */
export function LeagueBadge({ league, title }: { league?: string | null; title?: string }) {
  if (!league || !(league in LEAGUES)) return null;
  const meta = LEAGUES[league as LeagueCode];
  return (
    <span className="league-badge" data-league={league} title={title ?? meta.longName}>
      <span className="league-badge-dot" />
      {meta.name}
    </span>
  );
}
