import assert from 'node:assert/strict';
import test from 'node:test';
import { ROLE } from '../src/lib/contracts.js';
import { warnings } from '../src/lib/health.js';
import { A, NOW, state } from './fixtures.js';

const fine = { ok: true, problems: [], closed: {} };
const derived = (o = {}) => ({ queue: [], relayers: [{ account: A(70), balance: 10n ** 18n }], rounds: [], holders: [{ role: ROLE.GUARDIAN, account: A(71) }], ...o });
const has = (list, re, level) => list.some((w) => re.test(w.text) && (!level || w.level === level));
const after = (change) => { const s = state(); change(s); return warnings(s, fine, derived()); };

test('a healthy system has no warnings', () => assert.deepEqual(warnings(state(), fine, derived()), []));
test('each problem is reported', () => {
  assert.ok(has(after((s) => { s.pool.reserves -= 1n; }), /储备不足/, 'bad'));
  assert.ok(has(after((s) => { s.oracle.rateUpdatedAt = NOW - 86401n; }), /汇率已过期/, 'bad'));
  assert.ok(has(after((s) => { s.oracle.rateUpdatedAt = NOW - 70000n; }), /过期/, 'warn'));
  assert.ok(has(after((s) => { s.tank.balance = 1n; }), /gas tank 只剩/, 'bad'));
  assert.ok(has(after((s) => { s.tank.balance = 10n ** 17n; }), /不够一天/, 'warn'));
  assert.ok(has(after((s) => { s.tank.left.total = 0n; }), /预算已用完/, 'bad'));
  assert.ok(has(after((s) => { s.paused.GasTank = true; }), /GasTank 已暂停/));
  assert.ok(has(warnings(state(), fine, derived({ relayers: [] })), /没有登记的中继/));
  assert.ok(has(warnings(state(), fine, derived({ holders: [] })), /没有守护者/, 'bad'));
  assert.ok(has(warnings(state(), { ...fine, problems: ['x 没有合约代码'] }, null), /没有合约代码/, 'bad'));
  assert.ok(has(warnings(state(), fine, derived({ rounds: [{ round: 3n, status: 'final', funded: 1n, total: 2n }] })), /第 3 轮/));
});
test('the worst comes first', () => {
  const s = state(); s.paused.GasTank = true; s.pool.reserves = 0n;
  assert.equal(warnings(s, fine, derived())[0].level, 'bad');
});
