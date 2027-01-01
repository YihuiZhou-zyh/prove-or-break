import test from 'node:test';
import assert from 'node:assert/strict';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { Store } from '../src/store.js';
import { Engine } from '../src/engine.js';
import { PublicError } from '../src/errors.js';
import { silentLogger } from '../src/log.js';
import { FakeChain } from './helpers/fake-chain.js';

const GATEWAY = '0x00000000000000000000000000000000000000aa';
const GWEI = 10n ** 9n;

function setup(over = {}) {
  const chain = new FakeChain();
  const clock = { ms: 1_000_000_000 };
  const store = new Store(':memory:', { now: () => clock.ms });
  const gateway = {
    cap: 100n * GWEI,
    refuse: null,
    gasPriceCap: async () => gateway.cap,
    prepare: async (p, { gasPrice }) => {
      if (gateway.refuse) throw gateway.refuse;
      if (p.maxGasPrice && gasPrice > BigInt(p.maxGasPrice)) throw new PublicError(422, 'fee_above_max', '');
      return { to: GATEWAY, data: p.digest, gas: 100_000n };
    },
  };
  const config = { chainId: 31337, confirmations: 3, pollMs: 1000, stuckMs: 60_000, rebroadcastMs: 20_000, maxInFlight: 8,
    maxQueued: 100, maxGasPrice: 200n * GWEI, priorityFee: GWEI, minRelayerBalance: 0n, ...over };
  const account = privateKeyToAccount(generatePrivateKey());
  const make = () => new Engine({ store, chain, gateway, account, config, log: silentLogger, now: () => clock.ms });
  const add = (digest, nonce = 0, extra = {}) =>
    store.insertIntent({ digest, type: 'Action', user: '0xu' + digest, nonce, deadline: chain.now + 600, payload: { digest, ...extra } });
  const state = (d) => store.getIntent(d).state;
  return { chain, store, gateway, config, engine: make(), make, add, state, clock };
}

test('received -> submitted -> mined -> final only at the confirmation depth', async () => {
  const s = setup();
  s.add('0x01');
  await s.engine.tick();
  assert.equal(s.state('0x01'), 'submitted');
  s.chain.mine();
  await s.engine.tick();
  assert.equal(s.state('0x01'), 'mined');
  s.chain.mine();
  await s.engine.tick();
  assert.equal(s.state('0x01'), 'mined');
  s.chain.mine();
  await s.engine.tick();
  assert.equal(s.state('0x01'), 'final');
});

test('intents get consecutive transaction nonces even when ticks overlap', async () => {
  const s = setup();
  for (const d of ['0x01', '0x02', '0x03']) s.add(d);
  await Promise.all([s.engine.tick(), s.engine.tick(), s.engine.tick()]);
  assert.deepEqual(s.chain.sent.map((t) => t.nonce), [0, 1, 2]);
});

test('a lost broadcast answer never leads to a second transaction nonce', async () => {
  const s = setup();
  s.add('0x01');
  s.chain.sendError = new Error('socket hang up');
  await s.engine.tick();
  s.clock.ms += 30_000;
  await s.engine.tick();
  assert.equal(s.chain.sent.length, 2);
  assert.equal(new Set(s.chain.sent.map((t) => t.hash)).size, 1);
});

test('crash after write-ahead but before the broadcast: a restart sends the identical transaction', async () => {
  const s = setup();
  s.add('0x01');
  s.chain.dropSends = true;
  await s.engine.tick();
  s.chain.dropSends = false;
  await s.make().tick();
  assert.equal(s.chain.sent[1].hash, s.chain.sent[0].hash);
  s.chain.mine();
  await s.make().tick();
  assert.equal(s.state('0x01'), 'mined');
});

test('crash between submit and receipt: a restart finds the receipt and sends nothing', async () => {
  const s = setup();
  s.add('0x01');
  await s.engine.tick();
  s.chain.mine();
  await s.make().tick();
  assert.equal(s.state('0x01'), 'mined');
  assert.equal(s.chain.sent.length, 1);
});

test('a stuck transaction is bumped on the same nonce and never above the cap', async () => {
  const s = setup();
  s.gateway.cap = 20n * GWEI;
  s.add('0x01');
  for (let i = 0; i < 12; i++) {
    await s.engine.tick();
    s.clock.ms += 61_000;
  }
  const hashes = new Set(s.chain.sent.map((t) => t.hash));
  assert.ok(hashes.size > 2);
  assert.deepEqual([...new Set(s.chain.sent.map((t) => t.nonce))], [0]);
  assert.ok(s.chain.sent.every((t) => t.maxFee <= 20n * GWEI));
  s.chain.mine();
  await s.engine.tick();
  assert.equal(s.state('0x01'), 'mined');
});

test('a bump that would push the fee over what the user signed is not sent', async () => {
  const s = setup();
  s.add('0x01', 0, { maxGasPrice: String(14n * GWEI) });
  await s.engine.tick();
  s.clock.ms += 61_000;
  await s.engine.tick();
  assert.equal(new Set(s.chain.sent.map((t) => t.hash)).size, 1);
});

test('the original may still win after a bump', async () => {
  const s = setup();
  s.add('0x01');
  await s.engine.tick();
  const original = [...s.chain.mempool.values()][0];
  s.clock.ms += 61_000;
  await s.engine.tick();
  s.chain.mempool = new Map([[original.hash, original]]);
  s.chain.mine();
  await s.engine.tick();
  assert.equal(s.state('0x01'), 'mined');
  assert.equal(s.store.txsForDigest('0x01').find((t) => t.block_hash).hash, original.hash);
});

test('an intent that expires while stuck is cancelled on its own nonce and ends as replaced', async () => {
  const s = setup();
  s.add('0x01');
  await s.engine.tick();
  s.chain.now += 601;
  s.chain.mine({ empty: true });
  await s.engine.tick();
  const cancel = s.chain.sent.at(-1);
  assert.equal(cancel.data, '0x');
  assert.equal(cancel.nonce, 0);
  for (let i = 0; i < 3; i++) s.chain.mine();
  await s.engine.tick();
  assert.equal(s.state('0x01'), 'replaced');
});

test('a reorg moves a mined intent back to submitted and the same transaction is sent again', async () => {
  const s = setup();
  s.add('0x01');
  await s.engine.tick();
  s.chain.mine();
  await s.engine.tick();
  assert.equal(s.state('0x01'), 'mined');
  s.chain.reorg(1);
  s.clock.ms += 30_000;
  await s.engine.tick();
  assert.equal(s.state('0x01'), 'submitted');
  assert.equal(s.chain.sent.at(-1).hash, s.chain.sent[0].hash);
  for (let i = 0; i < 3; i++) s.chain.mine();
  await s.engine.tick();
  assert.equal(s.state('0x01'), 'final');
});

test('a transaction that reverts on chain ends as failed', async () => {
  const s = setup();
  s.add('0x01');
  await s.engine.tick();
  s.chain.mine({ success: () => false });
  s.chain.mine();
  s.chain.mine();
  await s.engine.tick();
  assert.equal(s.state('0x01'), 'failed');
});

test('a nonce used by somebody else fails the intent only after the confirmation depth', async () => {
  const s = setup();
  s.chain.dropSends = true;
  s.add('0x01');
  await s.engine.tick();
  s.chain.nonceBase = 1;
  await s.engine.tick();
  assert.equal(s.state('0x01'), 'submitted');
  for (let i = 0; i < 3; i++) s.chain.mine();
  await s.engine.tick();
  assert.equal(s.state('0x01'), 'failed');
  s.chain.dropSends = false;
  s.add('0x02');
  await s.engine.tick();
  assert.equal(s.chain.sent.at(-1).nonce, 1);
});

test('unknown pending transactions under our key stop new submissions', async () => {
  const s = setup();
  s.chain.extraPending = 1;
  s.add('0x01');
  await s.engine.tick();
  assert.equal(s.state('0x01'), 'received');
  assert.equal(s.engine.paused, 'foreign_pending_transactions');
  assert.equal(s.chain.sent.length, 0);
});

test('a refusal at send time costs no gas', async () => {
  const s = setup();
  s.gateway.refuse = new PublicError(503, 'tank_budget_exhausted', '');
  s.add('0x01');
  await s.engine.tick();
  assert.equal(s.store.getIntent('0x01').reason, 'tank_budget_exhausted');
  assert.equal(s.chain.sent.length, 0);
});

test('RPC trouble leaves an intent queued instead of failing it', async () => {
  const s = setup();
  s.gateway.refuse = new Error('timeout');
  s.add('0x01');
  await assert.rejects(s.engine.tick());
  assert.equal(s.state('0x01'), 'received');
  s.gateway.refuse = null;
  await s.engine.tick();
  assert.equal(s.state('0x01'), 'submitted');
});

test('a relayer that cannot afford the gas waits, and the intent expires unsent', async () => {
  const s = setup();
  s.chain.balanceWei = 1n;
  s.add('0x01');
  await s.engine.tick();
  assert.equal(s.engine.paused, 'relayer_balance_low');
  s.chain.now += 601;
  await s.engine.tick();
  assert.equal(s.store.getIntent('0x01').reason, 'expired');
  assert.equal(s.chain.sent.length, 0);
});

test('the number of transactions in flight is bounded', async () => {
  const s = setup({ maxInFlight: 2 });
  for (const d of ['0x01', '0x02', '0x03']) s.add(d);
  await s.engine.tick();
  assert.equal(s.chain.sent.length, 2);
  s.chain.mine();
  await s.engine.tick();
  assert.equal(s.chain.sent.length, 3);
});
