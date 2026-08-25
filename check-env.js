// check-env.js
// Verify .env is complete BEFORE you spend gas or wait on a deploy.
//
// Prints one line per variable: whether it's set, and a masked preview so you
// can spot a pasted-in-the-wrong-slot value without ever echoing a secret.
// Also sanity-checks the obvious shape mistakes (a publishable key where the
// secret key belongs, a private key missing its 0x, a URL with a trailing slash).
//
// Run: node check-env.js

import 'dotenv/config';

// Masked preview: enough to recognise a value, never enough to use it.
function mask(v) {
  if (!v) return '';
  if (v.length <= 12) return v.slice(0, 2) + '…';
  return `${v.slice(0, 6)}…${v.slice(-4)}  (${v.length} chars)`;
}

const CHECKS = [
  {
    key: 'PRIVATE_KEY',
    required: true,
    hint: 'Bradbury wallet that pays gas. Must also be the AIPredictor admin.',
    validate: (v) =>
      /^0x[0-9a-fA-F]{64}$/.test(v)
        ? null
        : 'expected 0x + 64 hex chars (add the 0x prefix if your wallet omitted it)',
  },
  {
    key: 'AI_PREDICTOR_ADDRESS',
    required: false,
    hint: 'Fill in AFTER running deploy-ai.js. The AI Call cron needs it.',
    validate: (v) =>
      /^0x[0-9a-fA-F]{40}$/.test(v) ? null : 'expected a 0x + 40 hex char address',
  },
  {
    key: 'SUPABASE_URL',
    required: true,
    hint: 'Supabase → Settings → API → Project URL',
    validate: (v) => {
      if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(v)) {
        return 'expected https://<ref>.supabase.co with no trailing slash or path';
      }
      return null;
    },
  },
  {
    key: 'SUPABASE_SERVICE_KEY',
    required: true,
    hint: 'Supabase → Settings → API → SECRET key. Backend only — never in the browser.',
    validate: (v) => {
      if (v.startsWith('sb_publishable_')) {
        return 'this is the PUBLISHABLE key — the backend needs the SECRET (sb_secret_…) key';
      }
      if (!v.startsWith('sb_secret_') && !v.startsWith('eyJ')) {
        return 'expected sb_secret_… (or a legacy service_role JWT starting eyJ)';
      }
      return null;
    },
  },
  {
    key: 'FOOTBALL_DATA_API_KEY',
    required: true,
    hint: 'football-data.org free API token (fixtures + live scores).',
    validate: (v) => (v.length >= 20 ? null : 'looks too short for a football-data token'),
  },
  {
    key: 'ABLY_API_KEY',
    required: false,
    hint: 'OPTIONAL — live-scores just skips broadcasting without it.',
    validate: (v) => (v.includes(':') ? null : 'expected an Ably key of the form <id>.<id>:<secret>'),
  },
  {
    key: 'CRON_SECRET',
    required: true,
    hint: 'Any random string. The cron endpoints require it as a bearer token.',
    validate: (v) => (v.length >= 16 ? null : 'use at least 16 chars — see the README for a generator'),
  },
];

let missing = 0;
let malformed = 0;

console.log('\nChecking .env …\n');

for (const { key, required, hint, validate } of CHECKS) {
  const raw = process.env[key];
  const v = (raw ?? '').trim();

  if (!v) {
    if (required) {
      console.log(`  ✗ ${key.padEnd(22)} MISSING   ${hint}`);
      missing++;
    } else {
      console.log(`  · ${key.padEnd(22)} not set   ${hint}`);
    }
    continue;
  }

  const problem = validate ? validate(v) : null;
  if (problem) {
    console.log(`  ! ${key.padEnd(22)} ${mask(v)}`);
    console.log(`    ${' '.repeat(22)} ${problem}`);
    malformed++;
  } else {
    console.log(`  ✓ ${key.padEnd(22)} ${mask(v)}`);
  }
}

console.log('');

if (missing || malformed) {
  console.log(`${missing} missing, ${malformed} malformed. Fix .env and re-run.\n`);
  process.exit(1);
}

console.log('All good. Next: paste schema.sql into Supabase, then');
console.log('  python generate_fixtures.py --matchdays 1-3\n');
