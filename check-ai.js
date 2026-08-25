// check-ai.js
// Read-only: poll get_prediction() on the AI Call contract for one match_id.
// Safe to run repeatedly — it never writes, so it won't fire another predict().
//
// Run: node check-ai.js [match_id]
//      node check-ai.js fl1_2027_md01_03
//      node check-ai.js bl1_2027_md01_09

import { createClient, createAccount } from 'genlayer-js';
import { testnetBradbury } from 'genlayer-js/chains';
import { readFileSync } from 'fs';
import 'dotenv/config';

const address =
  process.env.AI_PREDICTOR_ADDRESS ||
  readFileSync('./ai_predictor_address.txt', 'utf-8').trim();

// One deployed AIPredictor serves both leagues; the match_id says which fixture.
const MATCH_ID = process.argv[2] || 'fl1_2027_md01_01';

const account = createAccount(process.env.PRIVATE_KEY);
const client = createClient({ chain: testnetBradbury, account });

const pred = await client.readContract({
  address,
  functionName: 'get_prediction',
  args: [MATCH_ID],
});

console.log(`contract:  ${address}`);
console.log(`match_id:  ${MATCH_ID}`);
console.log('get_prediction:', pred);

if (pred?.has_prediction) {
  console.log(`\n\u2713 consensus OK  ->  pick=${pred.pick}, confidence=${pred.confidence}`);
  console.log(`  league: ${pred.league || '(pre-league build)'}`);
  console.log(`  reason: ${pred.reason}`);
} else {
  console.log('\n\u00b7 still not stored - wait another minute and run this again.');
}
