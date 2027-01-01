// Turns the output of script/Deploy.s.sol into public/addresses.<chainId>.json and checks it against the chain.
//   forge script script/Deploy.s.sol ... | tee deploy.log
//   node scripts/write-addresses.mjs --log deploy.log --rpc https://test.chain.opentensor.ai \
//        --broadcast ../broadcast/Deploy.s.sol/945/run-latest.json      (or --block <deployment block>)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkIntegrity, createChain } from '../src/lib/chain.js';
import { parseDeployment } from '../src/lib/contracts.js';

// Names printed by Deploy.s.sol.
const PRINTED = { PetAccessManager: 'PET_ACCESS_MANAGER', MockUSD: 'MOCK_USD', PbUSD: 'PBUSD', ReservePool: 'RESERVE_POOL', Treasury: 'TREASURY', IntentVerifier: 'INTENT_VERIFIER',
  DelegationRegistry: 'DELEGATION_REGISTRY', AccountPolicy: 'ACCOUNT_POLICY', FeeOracle: 'FEE_ORACLE', GasTank: 'GAS_TANK', ActionLedger: 'ACTION_LEDGER', ResultOracle: 'RESULT_ORACLE',
  PrizePool: 'PRIZE_POOL', PetGateway: 'PET_GATEWAY' };

export function fromLog(text, { rpcUrl, deployBlock }) {
  const value = (k) => new RegExp(`^\\s*${k}=(\\S+)\\s*$`, 'm').exec(text)?.[1];
  const json = { chainId: Number(value('CHAIN_ID')), rpcUrl, deployBlock: Number(deployBlock), contracts: Object.fromEntries(Object.entries(PRINTED).map(([n, k]) => [n, value(k)])) };
  parseDeployment(json, json.chainId);
  return json;
}
export const firstBlock = (broadcast) => Math.min(...broadcast.receipts.map((r) => Number(BigInt(r.blockNumber))));

export async function verify(json) {
  const { ok, problems } = await checkIntegrity(createChain(parseDeployment(json, json.chainId)));
  if (!ok) throw new Error(`the chain does not match:\n${problems.join('\n')}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : null);
  if (!opt('--log') || !opt('--rpc') || (!opt('--block') && !opt('--broadcast'))) { console.error('usage: --log <file> --rpc <url> (--broadcast <run-latest.json> | --block <n>)'); process.exit(2); }
  const deployBlock = opt('--block') ?? firstBlock(JSON.parse(readFileSync(resolve(opt('--broadcast')), 'utf8')));
  const json = fromLog(readFileSync(resolve(opt('--log')), 'utf8'), { rpcUrl: opt('--rpc'), deployBlock });
  await verify(json);
  const file = join(dirname(fileURLToPath(import.meta.url)), `../public/addresses.${json.chainId}.json`);
  writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
  console.log(`wrote ${file}`);
}
