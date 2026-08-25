// test-ai.js
// Smoke-test the AI Call contract end to end on a single fixture: submit
// predict(), record the tx hash, and tell you how to poll for the result.
//
// predict() is admin-only, so PRIVATE_KEY must be the wallet that deployed
// AIPredictor. It is idempotent per match_id — a second run on the same fixture
// reverts with "already has an AI prediction", which is a pass, not a failure.
//
// Run: node test-ai.js                        (defaults to a Ligue 1 fixture)
//      node test-ai.js <match_id> <home> <away> <YYYY-MM-DD> <FL1|BL1>
//
// Example (Bundesliga):
//      node test-ai.js bl1_2027_md01_09 "Bayern Munich" "Borussia Dortmund" 2026-08-29 BL1

import { createClient, createAccount } from 'genlayer-js';
import { testnetBradbury } from 'genlayer-js/chains';
import { readFileSync, writeFileSync } from 'fs';
import 'dotenv/config';

const address =
  process.env.AI_PREDICTOR_ADDRESS ||
  readFileSync('./ai_predictor_address.txt', 'utf-8').trim();

const [, , argId, argHome, argAway, argDate, argLeague] = process.argv;

// Defaults describe a real Ligue 1 opener so the script runs with no arguments.
const MATCH_ID = argId    || 'fl1_2027_md01_01';
const HOME     = argHome  || 'Paris Saint-Germain';
const AWAY     = argAway  || 'Marseille';
const DATE     = argDate  || '2026-08-22';
const LEAGUE   = (argLeague || (MATCH_ID.startsWith('bl1') ? 'BL1' : 'FL1')).toUpperCase();

if (!['FL1', 'BL1'].includes(LEAGUE)) {
  console.error(`Unknown league '${LEAGUE}' (expected FL1 or BL1)`);
  process.exit(1);
}

const account = createAccount(process.env.PRIVATE_KEY);
const client = createClient({ chain: testnetBradbury, account });
try { await client.initializeConsensusSmartContract(); } catch {}

console.log(`AIPredictor: ${address}`);
console.log(`admin wallet: ${account.address}`);
console.log(`fixture:     ${MATCH_ID} [${LEAGUE}] ${HOME} vs ${AWAY} on ${DATE}\n`);

// The league argument picks which BBC table the validators read as evidence.
console.log('evidence source:', await client.readContract({
  address, functionName: 'get_source', args: [LEAGUE],
}));

try {
  const txHash = await client.writeContract({
    address,
    functionName: 'predict',
    args: [MATCH_ID, HOME, AWAY, DATE, LEAGUE],
    value: 0n,
  });
  writeFileSync('./last-predict-tx.txt', txHash);
  console.log(`\n✓ predict() submitted`);
  console.log(`  tx: ${txHash}   (saved to last-predict-tx.txt)`);
  console.log(`\nBradbury finality takes minutes to hours. Poll with:`);
  console.log(`  node status-ai.js`);
  console.log(`  node check-ai.js ${MATCH_ID}`);
} catch (err) {
  if (/already has an AI prediction/i.test(err.message || '')) {
    console.log(`\n· ${MATCH_ID} already has a stored prediction (contract is idempotent).`);
    console.log(`  Read it with:  node check-ai.js ${MATCH_ID}`);
    console.log(`  Clear it with: reset("${MATCH_ID}") from the admin wallet.`);
  } else {
    console.error(`\n✗ FAILED: ${err.message}`);
    process.exit(1);
  }
}
