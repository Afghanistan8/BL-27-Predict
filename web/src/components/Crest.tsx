import { getCrestUrl, monogram } from "@/lib/crests";

/**
 * Club badge, with a monogram fallback for any club not in the registry.
 *
 * `league` narrows the lookup: a bare surname can exist in both Ligue 1 and the
 * Bundesliga, and passing the competition stops a French club ever borrowing a
 * German badge.
 */
export function Crest({
  team,
  league,
  size = 40,
  className = "team-crest",
}: {
  team?: string;
  league?: string | null;
  size?: number;
  className?: string;
}) {
  const url = getCrestUrl(team, league);
  if (!url) {
    return (
      <span className={`${className} crest-fallback`} aria-hidden="true">
        {monogram(team)}
      </span>
    );
  }
  // Plain <img> (not next/image): crests are tiny and external; avoids the
  // optimizer round-trip and keeps parity with the vanilla frontend.
  // eslint-disable-next-line @next/next/no-img-element
  return (
    <img
      src={url}
      alt={team || ""}
      className={className}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
    />
  );
}
