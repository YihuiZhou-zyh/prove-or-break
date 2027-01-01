import assert from 'node:assert/strict';
import test from 'node:test';
import { ACTIONS, buildCall } from '../src/lib/actions.js';
import { ROLE } from '../src/lib/contracts.js';
import { buildQueue, canCancel, canExecute, isOpen } from '../src/lib/queue.js';
import { A, addresses } from './fixtures.js';

const ID = (n) => `0x${String(n).repeat(64)}`;
const sched = (id, nonce, when, o = {}) => ({ eventName: 'OperationScheduled', args: { operationId: ID(id), nonce, schedule: when, caller: A(50), target: addresses.FeeOracle, data: '0x', ...o } });
const end = (eventName, id, nonce) => ({ eventName, args: { operationId: ID(id), nonce } });
const live = (...list) => new Map(list.map(([id, when, nonce]) => [ID(id), { when: BigInt(when), nonce }]));

test('status follows time', () => {
  const at = (now) => buildQueue([sched(1, 1, 1000)], live([1, 1000, 1]), now)[0].status;
  assert.equal(at(999n), 'waiting');
  assert.equal(at(1000n), 'ready');
  assert.equal(at(1000n + 604799n), 'ready');
  assert.equal(at(1000n + 604800n), 'expired');
});
test('an operation scheduled again after it ran is a second entry', () => {
  const q = buildQueue([sched(1, 1, 1000), end('OperationExecuted', 1, 1), sched(1, 2, 5000)], live([1, 5000, 2]), 4000n);
  assert.deepEqual(q.map((e) => [e.nonce, e.status]), [[2, 'waiting'], [1, 'executed']]);
});
test('cancelled, and closed on chain before its event was seen', () => {
  assert.equal(buildQueue([sched(1, 1, 1000), end('OperationCanceled', 1, 1)], live([1, 0, 1]), 10n)[0].status, 'canceled');
  const gone = buildQueue([sched(1, 1, 1000)], live([1, 0, 1]), 10n)[0];
  assert.equal(gone.status, 'gone');
  assert.equal(isOpen(gone), false);
  assert.equal(buildQueue([sched(1, 1, 1000)], live([1, 9000, 2]), 10n)[0].status, 'superseded');
});
test('only the scheduler executes, and only when ready', () => {
  const [e] = buildQueue([sched(1, 1, 1000)], live([1, 1000, 1]), 2000n);
  assert.ok(canExecute(e, A(50).toLowerCase()));
  assert.ok(!canExecute(e, A(51)));
  assert.ok(!canExecute(e, null));
  assert.ok(!canExecute({ ...e, status: 'waiting' }, A(50)));
});
test('cancelling: scheduler, admin, guardian; not others; not when closed', () => {
  const [e] = buildQueue([sched(1, 1, 1000)], live([1, 1000, 1]), 2000n);
  const held = (...ids) => new Map(ids.map((i) => [i, {}]));
  assert.ok(canCancel(e, A(50), held()));
  assert.ok(canCancel(e, A(51), held(ROLE.ADMIN)));
  assert.ok(canCancel(e, A(51), held(ROLE.GUARDIAN)));
  assert.ok(!canCancel(e, A(51), held(ROLE.PRICING, ROLE.RELAYER)));
  assert.ok(!canCancel({ ...e, status: 'executed' }, A(50), held(ROLE.ADMIN)));
});
test('a guardian cannot cancel the removal of a guardian, an admin can', () => {
  const data = (roleId) => buildCall(ACTIONS.get('PetAccessManager.revokeRole'), { roleId, account: A(60) });
  const entry = (roleId) => buildQueue([sched(1, 1, 1000, { target: addresses.PetAccessManager, data: data(roleId) })], live([1, 1000, 1]), 2000n)[0];
  const guardian = new Map([[ROLE.GUARDIAN, {}]]);
  assert.ok(!canCancel(entry(ROLE.GUARDIAN), A(60), guardian));
  assert.ok(canCancel(entry(ROLE.PRICING), A(60), guardian));
  assert.ok(canCancel(entry(ROLE.GUARDIAN), A(60), new Map([[ROLE.GUARDIAN, {}], [ROLE.ADMIN, {}]])));
});
