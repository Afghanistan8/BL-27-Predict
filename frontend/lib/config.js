/* lib/config.js — Bradbury testnet + BL'27 Predict Supabase config */

// BL'27 Predict uses its OWN dedicated Supabase project.
// Create one, run schema.sql in its SQL editor, then paste the URL here.
export const SUPABASE_URL = 'https://zrmtynbaphvytgpbiquw.supabase.co';

// ⚠️ PASTE THE PROJECT'S *PUBLISHABLE* KEY HERE (starts with sb_publishable_).
// Supabase dashboard → your project → Settings → API keys → "Publishable"
// (the renamed anon key). This is safe to ship in the browser; RLS restricts it
// to public reads. The secret key stays server-side only.
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_P7wrcuhfVnJtn8SvFvIYJw_y2-szxH3';

// GenLayer Bradbury testnet — DO NOT CHANGE
export const STUDIONET = {
  chainId: '0x107d',
  chainIdDecimal: 4221,
  chainName: 'GenLayer Bradbury',
  rpcUrls: ['https://rpc-bradbury.genlayer.com'],
  blockExplorerUrls: ['https://explorer-bradbury.genlayer.com'],
  nativeCurrency: { name: 'GEN', symbol: 'GEN', decimals: 18 },
};

export const MIN_STAKE_GEN = 2;

// Secure mirror API (the Vercel cron project). Writes to Supabase are never
// done from the browser — they go through these endpoints, which verify the
// claim against the contract (or a wallet signature) before writing. This is
// what stops anyone forging leaderboard / prediction rows with the public key.
export const MIRROR_API_BASE = 'https://bl27-predict-cron.vercel.app';

/* ------------------------------------------------------------------ leagues
 *
 * The single place the app declares which competitions it runs. Everything
 * else — filters, badges, standings panels, empty states — derives from this,
 * so adding or renaming a league is a one-line change here.
 */
export const LEAGUES = {
  FL1: {
    code: 'FL1',
    name: 'Ligue 1',
    longName: 'French Ligue 1',
    short: 'L1',
    // BBC Sport table — the same publisher the contracts resolve against.
    tableUrl: 'https://www.bbc.com/sport/football/french-ligue-one/table',
  },
  BL1: {
    code: 'BL1',
    name: 'Bundesliga',
    longName: 'German Bundesliga',
    short: 'BL',
    tableUrl: 'https://www.bbc.com/sport/football/german-bundesliga/table',
  },
};

// Display order wherever both leagues appear together.
export const LEAGUE_ORDER = ['FL1', 'BL1'];

export function leagueName(code) {
  return LEAGUES[code]?.name || code || '';
}

export const SEASON_LABEL = '26/27';
