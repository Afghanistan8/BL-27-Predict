/* Shared config for BL'27 Predict (Ligue 1 + Bundesliga, 2026/27).
 *
 * The Supabase publishable key is public by design (RLS-restricted, rate
 * limited) — the same key the vanilla frontend ships with, safe to embed.
 */

export const SUPABASE_URL = "https://zrmtynbaphvytgpbiquw.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_P7wrcuhfVnJtn8SvFvIYJw_y2-szxH3";

// GenLayer Bradbury testnet.
export const BRADBURY = {
  chainIdHex: "0x107d",
  chainIdDecimal: 4221,
  chainName: "GenLayer Bradbury",
  rpcUrl: "https://rpc-bradbury.genlayer.com",
  explorerUrl: "https://explorer-bradbury.genlayer.com",
  nativeCurrency: { name: "GEN", symbol: "GEN", decimals: 18 },
};

export const MIN_STAKE_GEN = 2;

// The AI Call contract (ONE instance for both leagues, keyed by match_id).
// Paste the address printed by deploy-ai.js.
//
// The UI reads AI picks from the Supabase mirror rather than on-chain — a
// sub-second read instead of one contract call per fixture — so nothing here
// depends on this at runtime. It's kept so a page CAN read the contract
// directly (e.g. to verify a pick) without hunting for the address.
export const AI_PREDICTOR_ADDRESS =
  "0xc5FF5037457353669b88C139277aFD1F86Ac1B51" as `0x${string}`;

// Secure mirror API (the Vercel cron project) — chain-verified Supabase writes.
export const MIRROR_API_BASE = "https://bl27-predict-cron.vercel.app";

/* ------------------------------------------------------------------ leagues
 *
 * The single place the app declares which competitions it runs. Filters,
 * badges, standings panels and empty states all derive from this.
 */
export type LeagueCode = "FL1" | "BL1";

export const LEAGUES: Record<LeagueCode, {
  code: LeagueCode;
  name: string;
  longName: string;
  short: string;
  tableUrl: string;
}> = {
  FL1: {
    code: "FL1",
    name: "Ligue 1",
    longName: "French Ligue 1",
    short: "L1",
    // BBC Sport — the same publisher the contracts resolve against.
    tableUrl: "https://www.bbc.com/sport/football/french-ligue-one/table",
  },
  BL1: {
    code: "BL1",
    name: "Bundesliga",
    longName: "German Bundesliga",
    short: "BL",
    tableUrl: "https://www.bbc.com/sport/football/german-bundesliga/table",
  },
};

export const LEAGUE_ORDER: LeagueCode[] = ["FL1", "BL1"];

export function leagueName(code?: string | null): string {
  if (!code) return "";
  return LEAGUES[code as LeagueCode]?.name ?? code;
}

export function leagueLongName(code?: string | null): string {
  if (!code) return "";
  return LEAGUES[code as LeagueCode]?.longName ?? code;
}

export const SEASON_LABEL = "26/27";
