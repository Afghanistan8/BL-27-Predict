// deploy.js
// Deploy PredictionMarket contracts to GenLayer Bradbury for the 2026/27
// French Ligue 1 (FL1) + German Bundesliga (BL1) seasons.
//
// Deploys every fixture in fixtures.json by default. Filters keep each run
// comfortably short:
//   node deploy.js                       all fixtures in fixtures.json
//   node deploy.js --matchday 1          only matchday 1 (both leagues)
//   node deploy.js --league FL1          only Ligue 1
//   node deploy.js --league BL1 --matchday 3
//   node deploy.js --limit 10            stop after 10 successful deploys
//
// Writes each contract address + match metadata to Supabase.
//
// Resumable: if interrupted, re-running skips matches already deployed
// (uses deploy_checkpoint.json as a local log). The checkpoint records the
// contract address the moment it's deployed - BEFORE the Supabase mirror - so
// a transient Supabase error can never cause a duplicate contract deploy.

import { createClient, createAccount } from 'genlayer-js';
import { testnetBradbury } from 'genlayer-js/chains';
import { TransactionStatus } from 'genlayer-js/types';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import 'dotenv/config';


// ----------------------------------------------------- env
const { PRIVATE_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
if (!PRIVATE_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
  console.error('Missing env vars. Copy .env.example to .env and fill in.');
  process.exit(1);
}

// ----------------------------------------------------- CLI filters
function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : null;
}
const onlyMatchday = argValue('--matchday') !== null ? Number(argValue('--matchday')) : null;
const onlyLeague = argValue('--league') ? argValue('--league').toUpperCase() : null;
const limit = argValue('--limit') !== null ? Number(argValue('--limit')) : Infinity;

if (onlyLeague && !['FL1', 'BL1'].includes(onlyLeague)) {
  console.error(`Unknown --league '${onlyLeague}' (expected FL1 or BL1)`);
  process.exit(1);
}

// ----------------------------------------------------- inputs
const contractCode = readFileSync('./prediction_market.py', 'utf-8');
let fixtures = JSON.parse(readFileSync('./fixtures.json', 'utf-8'));

// fixtures.json ships empty — it is GENERATED from live football-data.org data
// so kickoff times (the on-chain betting deadline) are always real. Deploying
// against invented times would mint markets that close at the wrong moment.
if (!Array.isArray(fixtures) || fixtures.length === 0) {
  console.error(
    'fixtures.json is empty. Generate it first:\n' +
    '  python generate_fixtures.py                  # matchdays 1-10, both leagues\n' +
    '  python generate_fixtures.py --all            # the full season\n' +
    '  python generate_fixtures.py --league FL1     # one league\n\n' +
    'See fixtures.example.json for the expected shape.'
  );
  process.exit(1);
}

// Every fixture must name a league — the contract needs it to pick the right
// competition and club-name alias table when it resolves.
const badLeague = fixtures.filter((f) => f.league !== 'FL1' && f.league !== 'BL1');
if (badLeague.length) {
  console.error(
    `fixtures.json has ${badLeague.length} fixture(s) with a missing/unknown league ` +
    `(expected 'FL1' or 'BL1'). First: ${JSON.stringify(badLeague[0])}\n` +
    'Re-run generate_fixtures.py to rebuild it.'
  );
  process.exit(1);
}

if (onlyLeague) {
  fixtures = fixtures.filter((f) => f.league === onlyLeague);
  console.log(`Filtered to league ${onlyLeague}: ${fixtures.length} fixtures`);
}
if (onlyMatchday !== null) {
  fixtures = fixtures.filter((f) => f.matchday === onlyMatchday);
  console.log(`Filtered to matchday ${onlyMatchday}: ${fixtures.length} fixtures`);
}
console.log(`Loaded ${fixtures.length} fixtures and contract source\n`);

// ----------------------------------------------------- clients
const account = createAccount(PRIVATE_KEY);
console.log(`Deploying from: ${account.address}`);

const client = createClient({
  chain: testnetBradbury,
  account,
});

const sb = createSupabaseClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

// ----------------------------------------------------- checkpoint
const checkpointPath = './deploy_checkpoint.json';
let deployed = {};
if (existsSync(checkpointPath)) {
  deployed = JSON.parse(readFileSync(checkpointPath, 'utf-8'));
  console.log(`Resuming: ${Object.keys(deployed).length} already deployed\n`);
}
const saveCheckpoint = () =>
  writeFileSync(checkpointPath, JSON.stringify(deployed, null, 2));

// ----------------------------------------------------- helpers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function dateFromKickoff(kickoff_ts) {
  // YYYY-MM-DD in UTC - what the contract uses to build the BBC + ESPN URLs
  return new Date(kickoff_ts * 1000).toISOString().slice(0, 10);
}

// The two — and only two — resolution sources, built per fixture date.
// Passing them explicitly (rather than letting the constructor derive them)
// keeps the deployed source URLs visible in this script and in the deploy log.
function sourcesFor(game_date) {
  return {
    primary: `https://www.bbc.com/sport/football/scores-fixtures/${game_date}`,
    secondary: `https://www.espn.com/soccer/scoreboard/_/date/${game_date.replace(/-/g, '')}`,
  };
}

function extractContractAddress(receipt) {
  return (
    receipt?.data?.contract_address ||
    receipt?.contract_address ||
    receipt?.contractAddress ||
    receipt?.recipient ||
    receipt?.to ||
    receipt?.tx_data_decoded?.contract_address ||
    receipt?.tx_data?.contract_address ||
    null
  );
}

// ----------------------------------------------------- main loop
let okCount = 0;
let skipCount = 0;
let failCount = 0;
const failures = [];
const mirrorFailures = [];
const perLeague = { FL1: 0, BL1: 0 };

// Mirror one match's metadata + zeroed pools to Supabase. Called for freshly
// deployed AND already-checkpointed matches, so a re-run after the tables are
// created backfills any mirror that failed the first time. Best-effort.
async function mirrorToSupabase(f, contractAddress) {
  try {
    const { error: mErr } = await sb.from('matches').upsert({
      match_id: f.match_id,
      contract_address: contractAddress,
      league: f.league,
      home: f.home,
      away: f.away,
      kickoff_ts: f.kickoff_ts,
      matchday: f.matchday,
      external_match_id: f.external_match_id ?? null,
      status: 'scheduled',
    });
    if (mErr) throw new Error(`matches.upsert: ${mErr.message}`);

    const { error: pErr } = await sb.from('pools').upsert({
      match_id: f.match_id,
      pool_home_wei: 0,
      pool_draw_wei: 0,
      pool_away_wei: 0,
      total_wei: 0,
    });
    if (pErr) throw new Error(`pools.upsert: ${pErr.message}`);
    return true;
  } catch (sbErr) {
    mirrorFailures.push({ match_id: f.match_id, contract_address: contractAddress, error: sbErr.message });
    return false;
  }
}

// The betting deadline is the kickoff itself (submit_prediction reverts at/after
// kickoff_ts), so a market for a match that has ALREADY started can never take a
// bet. Skip any such fixture entirely — don't deploy it and don't re-mirror it.
const nowSec = Math.floor(Date.now() / 1000);

for (let i = 0; i < fixtures.length; i++) {
  if (okCount >= limit) {
    console.log(`\nReached --limit ${limit}; stopping. Re-run to continue.`);
    break;
  }

  const f = fixtures[i];
  const game_date = dateFromKickoff(f.kickoff_ts);
  const label = `[${i + 1}/${fixtures.length}] ${f.match_id} (${f.league}) ${f.home} vs ${f.away} (${game_date})`;

  if (f.kickoff_ts <= nowSec) {
    console.log(`- ${label}  ->  SKIPPED (kickoff already passed; betting is closed)`);
    skipCount++;
    continue;
  }

  if (deployed[f.match_id]) {
    const ok = await mirrorToSupabase(f, deployed[f.match_id]);
    console.log(`= ${label}  ->  ${deployed[f.match_id]}  (already deployed${ok ? ', mirror ok' : ', mirror failed'})`);
    skipCount++;
    continue;
  }

  console.log(`\n-> ${label}`);

  try {
    // Constructor:
    //   (team1, team2, game_date, kickoff_ts,
    //    resolution_url, resolution_url_2, league, match_id)
    //
    // kickoff_ts (Unix epoch seconds) is the on-chain betting deadline:
    // submit_prediction() reverts at/after it, so no stake lands post-kickoff.
    // resolution_url / resolution_url_2 are BBC (primary) + ESPN (secondary);
    // league tells the contract which competition and club-name alias table
    // the resolution prompt should use.
    const { primary, secondary } = sourcesFor(game_date);
    const txHash = await client.deployContract({
      code: contractCode,
      args: [
        f.home,
        f.away,
        game_date,
        f.kickoff_ts,
        primary,
        secondary,
        f.league,
        f.match_id,
      ],
      leaderOnly: false,
    });
    console.log(`  tx: ${txHash}`);

    const receipt = await client.waitForTransactionReceipt({
      hash: txHash,
      status: TransactionStatus.ACCEPTED,
      retries: 60,    // up to ~5 min
      interval: 5000,
    });

    const contractAddress = extractContractAddress(receipt);
    if (!contractAddress) {
      console.error('  receipt:', JSON.stringify(receipt, (k, v) => typeof v === 'bigint' ? v.toString() : v, 2).slice(0, 2000));
      throw new Error('No contract_address in receipt');
    }
    console.log(`  OK ${contractAddress}`);

    // Record the address IMMEDIATELY, before the Supabase mirror. A Supabase
    // hiccup must never make us redeploy a contract that already exists.
    deployed[f.match_id] = contractAddress;
    saveCheckpoint();
    okCount++;
    perLeague[f.league] = (perLeague[f.league] || 0) + 1;

    const ok = await mirrorToSupabase(f, contractAddress);
    if (!ok) console.error(`  ! deployed OK but Supabase mirror failed (will retry on re-run)`);

    // Small pause between deploys (be gentle to the network)
    await sleep(2000);
  } catch (err) {
    console.error(`  x FAILED: ${err.message}`);
    failures.push({ match_id: f.match_id, error: err.message });
    failCount++;
  }
}

// ----------------------------------------------------- summary
console.log('\n========== DEPLOY COMPLETE ==========');
console.log(`Deployed:  ${okCount}   (FL1: ${perLeague.FL1 || 0}, BL1: ${perLeague.BL1 || 0})`);
console.log(`Skipped:   ${skipCount}  (already in checkpoint, or kicked off)`);
console.log(`Failed:    ${failCount}`);
console.log(`Total:     ${fixtures.length}`);

if (mirrorFailures.length) {
  console.log('\nSupabase mirror failures (contracts ARE deployed; re-run to retry mirrors once tables exist):');
  mirrorFailures.forEach((f) => console.log(`  ${f.match_id}: ${f.contract_address} - ${f.error}`));
}

if (failures.length) {
  console.log('\nFailed deploys:');
  failures.forEach((f) => console.log(`  ${f.match_id}: ${f.error}`));
  console.log('\nRe-run this script to retry failed deploys (checkpoint prevents duplicates).');
  process.exit(1);
}

if (!mirrorFailures.length && !failures.length) {
  console.log('\nAll matches deployed and indexed in Supabase.');
}
