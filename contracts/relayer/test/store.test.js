import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, DuplicateNonceError, FreeLimitError } from '../src/store.js';

const intent = (digest, nonce = 0, user = '0xa') => ({ digest, type: 'Action', user, nonce, deadline: 10, payload: { digest } });
const tx = (hash) => ({ hash, kind: 'action', raw: '0x', maxFee: 1n, maxPriority: 1n, gas: 1n });

function tempDb(t) {
  const dir = mkdtempSync(join(tmpdir(), 'relayer-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'r.db');
}

test('a digest is accepted once, also after a restart', (t) => {
  const path = tempDb(t);
  let s = new Store(path);
  assert.equal(s.insertIntent(intent('0x1')), true);
  assert.equal(s.insertIntent(intent('0x1')), false);
  s.close();
  s = new Store(path);
  assert.equal(s.insertIntent(intent('0x1')), false);
  s.close();
});

test('two open intents cannot share a user nonce; a settled one frees it', () => {
  const s = new Store(':memory:');
  s.insertIntent(intent('0x1'));
  assert.throws(() => s.insertIntent(intent('0x2')), DuplicateNonceError);
  assert.equal(s.insertIntent(intent('0x3', 0, '0xb')), true);
  s.settle('0x1', 'failed', 'x');
  assert.equal(s.insertIntent(intent('0x2')), true);
});

test('one relayer nonce serves one intent, and a failed write leaves nothing behind', () => {
  const s = new Store(':memory:');
  s.insertIntent(intent('0x1'));
  s.insertIntent(intent('0x2', 1));
  s.recordSubmission({ digest: '0x1', txNonce: 7, reservedWei: 1n, tx: tx('0xaa') });
  assert.throws(() => s.recordSubmission({ digest: '0x2', txNonce: 7, reservedWei: 1n, tx: tx('0xbb') }));
  assert.equal(s.getIntent('0x2').state, 'received');
  assert.equal(s.txsForDigest('0x2').length, 0);
});

test('illegal state transitions are rejected', () => {
  const s = new Store(':memory:');
  s.insertIntent(intent('0x1'));
  assert.throws(() => s.settle('0x1', 'final'), /illegal transition/);
  s.recordSubmission({ digest: '0x1', txNonce: 0, reservedWei: 1n, tx: tx('0xaa') });
  s.recordMined('0x1', '0xaa', { blockNumber: 1n, blockHash: '0xb', success: true });
  s.settle('0x1', 'final');
  for (const to of ['failed', 'replaced', 'final']) assert.throws(() => s.settle('0x1', to), /illegal transition/);
});

test('a second process cannot open the same database, and the file is private', (t) => {
  const path = tempDb(t);
  const s = new Store(path);
  assert.throws(() => new Store(path), /in use by another process/);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  s.close();
  new Store(path).close();
});

test('a database is tied to one chain and gateway', () => {
  const s = new Store(':memory:');
  s.bind({ chainId: 945 });
  s.bind({ chainId: 945 });
  assert.throws(() => s.bind({ chainId: 31337 }), /different chainId/);
});

test('pruning removes only old settled intents and keeps the highest relayer nonce', () => {
  let now = 1_000_000;
  const s = new Store(':memory:', { now: () => now });
  for (const [i, d] of ['0x1', '0x2', '0x3'].entries()) s.insertIntent(intent(d, i));
  s.recordSubmission({ digest: '0x1', txNonce: 0, reservedWei: 1n, tx: tx('0xaa') });
  s.recordSubmission({ digest: '0x2', txNonce: 1, reservedWei: 1n, tx: tx('0xbb') });
  for (const [d, h] of [['0x1', '0xaa'], ['0x2', '0xbb']]) {
    s.recordMined(d, h, { blockNumber: 1n, blockHash: '0xb', success: true });
    s.settle(d, 'final');
  }
  now += 10_000_000;
  assert.equal(s.prune(1000), 1);
  assert.equal(s.getIntent('0x1'), undefined);
  assert.equal(s.maxTxNonce(), 1);
  assert.equal(s.getIntent('0x3').state, 'received');
});

const GWEI = 10n ** 9n;
const MIDNIGHT = 20_000 * 86_400;
const free = (over = {}) => ({ at: MIDNIGHT + 40_000, ip: '203.0.113.7', costWei: GWEI, hourlyWei: 1000n * GWEI, perIp: 2, ...over });
let seq = 0;
/** A fresh account every time, as somebody farming free actions would use. */
const use = (s, over) => {
  const digest = `0xf${seq++}`;
  s.insertIntent({ ...intent(digest, 0, digest), free: free(over) });
  return digest;
};
const limited = (scope, retryAfter) => (e) => {
  assert.ok(e instanceof FreeLimitError, e.stack);
  assert.deepEqual([e.scope, e.retryAfter], [scope, retryAfter]);
  return true;
};

test('fresh accounts from one IP share one daily allowance, and the refused intent is not stored', () => {
  const s = new Store(':memory:');
  use(s); use(s);
  const before = seq;
  assert.throws(() => use(s), limited('ip', 46_400));
  assert.equal(s.getIntent(`0xf${before}`), undefined);
  use(s, { ip: '203.0.113.8' });
});

test('the allowance survives a restart and starts again on the next UTC day, when the old hashes go', (t) => {
  const path = tempDb(t);
  let s = new Store(path, { ipSecret: 'k' });
  use(s); use(s);
  s.close();
  s = new Store(path, { ipSecret: 'k' });
  assert.throws(() => use(s), limited('ip', 46_400));
  const hashes = () => s.db.prepare('SELECT ip_hash FROM free_uses WHERE ip_hash IS NOT NULL').all().map((r) => r.ip_hash);
  const [old] = hashes();
  const salt = s.db.prepare('SELECT salt FROM ip_salts').get().salt;
  assert.throws(() => use(s, { at: MIDNIGHT + 86_399 }), limited('ip', 1));
  use(s, { at: MIDNIGHT + 86_400 });
  assert.equal(hashes().length, 1);
  assert.notEqual(hashes()[0], old);
  // A block from just before midnight, after a reorg, does not bring the old day back.
  use(s, { at: MIDNIGHT + 86_399 });
  assert.throws(() => use(s, { at: MIDNIGHT + 86_399 }), FreeLimitError);
  s.close();
  const bytes = readFileSync(path).toString('latin1');
  for (const gone of [old, salt, '203.0.113.7']) assert.ok(!bytes.includes(gone));
});

test('hashes are erased at the day change even when nobody plays', () => {
  const s = new Store(':memory:');
  use(s);
  s.forgetOldIps(MIDNIGHT + 86_400);
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM free_uses WHERE ip_hash IS NOT NULL').get().n, 0);
});

test('all IPs together can spend only the hourly share, over a sliding hour', () => {
  const s = new Store(':memory:');
  const at = MIDNIGHT + 40_000;
  const one = (i, t) => use(s, { ip: `ip${i}`, at: t, costWei: 400n * GWEI });
  one(1, at); one(2, at + 600);
  assert.throws(() => one(3, at + 601), limited('hour', 2_999));
  assert.throws(() => use(s, { ip: null, at: at + 601, costWei: 400n * GWEI }), limited('hour', 2_999)); // a VIP
  use(s, { enforce: false, at: at + 602, costWei: 400n * GWEI }); // a claim: counted, never held back
  assert.throws(() => one(3, at + 3_601), limited('hour', 599));
  one(3, at + 4_203);
});

test('a budget smaller than one action still lets one through per hour', () => {
  const s = new Store(':memory:');
  use(s, { hourlyWei: 0n });
  assert.throws(() => use(s, { ip: 'b', hourlyWei: 0n }), limited('hour', 3_600));
});

test('the real cost replaces the estimate; a refusal before sending gives the use back, a revert does not', () => {
  const s = new Store(':memory:');
  const spent = () => s.db.prepare('SELECT coalesce(sum(cost_gwei), 0) AS n FROM free_uses').get().n;
  const a = use(s, { costWei: 500n * GWEI });
  s.recordSubmission({ digest: a, txNonce: 0, reservedWei: 1n, tx: tx('0xaa') });
  s.recordMined(a, '0xaa', { blockNumber: 1n, blockHash: '0xb', success: false, costWei: 300n * GWEI });
  s.settle(a, 'failed', 'reverted_on_chain');
  assert.equal(spent(), 300);
  const b = use(s, { costWei: 500n * GWEI });
  s.settle(b, 'failed', 'expired');
  assert.equal(spent(), 300);
  use(s);
  assert.throws(() => use(s), FreeLimitError);
});
