import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { encodeFunctionData } from 'viem';
import { ACTIONS, actionOf, buildCall, dangerOf, describeCall, diffRows, isNoop, rateBounds, readForm } from '../src/lib/actions.js';
import { accessFor, mayUse } from '../src/lib/access.js';
import { ABI, DELAYED_ROLES, RESTRICTED, ROLE, parseDeployment } from '../src/lib/contracts.js';
import { PARAMETERS } from '../src/lib/errors.js';
import { ROLE_INFO } from '../src/lib/types.js';
import { MAX_U64, reasonHash } from '../src/lib/units.js';
import { A, NOW, addresses, state } from './fixtures.js';

const form = (id, text, s = state()) => readForm(ACTIONS.get(id), text, s, NOW);

/** Restricted functions a person never calls, or that the panel leaves out on purpose. README lists the same. */
export const NOT_OFFERED = ['PetAccessManager.setRoleGuardian', 'PetAccessManager.updateAuthority', 'IntentVerifier.verifyAction', 'IntentVerifier.verifyTransfer', 'IntentVerifier.verifyRedeem',
  'IntentVerifier.verifyClaim', 'IntentVerifier.verifyDelegate', 'DelegationRegistry.setSessionBySig', 'DelegationRegistry.spend', 'AccountPolicy.consume', 'GasTank.reimburse', 'ActionLedger.record'].sort();

test('every restricted function in the contracts is offered, or is on the known list', () => {
  const missing = Object.entries(RESTRICTED).flatMap(([c, fns]) => fns.filter((f) => !actionOf(c, f) || actionOf(c, f).hidden).map((f) => `${c}.${f}`)).sort();
  assert.deepEqual(missing, NOT_OFFERED);
});
test('the restricted list matches the modifiers in the source', () => {
  const dir = new URL('../../src/', import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sol') && f !== 'Module.sol')) {
    const name = file.slice(0, -4);
    const src = readFileSync(new URL(file, dir), 'utf8');
    const found = [...src.matchAll(/function (\w+)\([^)]*\)[^{;]*\brestricted\b[^{;]*\{/g)].map((m) => m[1]);
    for (const f of found) assert.ok(RESTRICTED[name]?.includes(f), `${name}.${f}`);
  }
});
test('action arguments line up with the ABI', () => {
  for (const a of ACTIONS.values()) {
    if (!a.fn) continue;
    const f = ABI[a.contract].find((e) => e.type === 'function' && e.name === a.fn);
    const flat = f.inputs.flatMap((i) => i.components ?? [i]);
    assert.equal(a.args.length, flat.length, a.id);
    flat.forEach((i, n) => {
      const type = a.args[n][2];
      if (i.type === 'address') assert.ok(['address', 'target'].includes(type), `${a.id} ${i.name}`);
      if (i.type === 'bool') assert.equal(type, 'bool');
      if (i.type === 'bytes32') assert.equal(type, 'reason');
    });
  }
});
test('roles and parameters all have a Chinese name', () => {
  for (const k of Object.keys(ROLE)) assert.ok(ROLE_INFO[k], k);
  const names = new Set();
  for (const f of ['ReservePool', 'AccountPolicy', 'FeeOracle', 'GasTank', 'ResultOracle', 'PetGateway']) for (const m of readFileSync(new URL(`../../src/${f}.sol`, import.meta.url), 'utf8').matchAll(/(?:_requireInRange|ParameterChanged)\("(\w+)"/g)) names.add(m[1]);
  assert.ok(names.size > 10);
  for (const n of names) assert.ok(PARAMETERS[n], n);
});

test('bounds: both edges pass, one step beyond fails', () => {
  const cases = [
    ['ReservePool.setRedeemFee', 'redeemFeeBps', ['0', '1'], ['1.01']],
    ['FeeOracle.setMarkup', 'markupBps', ['0', '100'], ['100.01']],
    ['FeeOracle.setRate', 'rate', ['270', '330'], ['269.999999', '330.000001']],
    ['ResultOracle.setChallengePeriod', 'challengePeriod', ['10m', '7d'], ['599s', '604801s']],
    ['AccountPolicy.setMinInterval', 'minInterval', ['0', '1h'], ['3601s']],
    ['Treasury.withdraw', 'amount', ['0.000001', '5'], ['0', '5.000001'], { to: A(50) }],
    ['GasTank.withdraw', 'amount', ['0.000000001', '2'], ['0', '2.000000001']],
  ];
  for (const [id, key, good, bad, rest = {}] of cases) {
    for (const v of good) assert.ok(form(id, { ...rest, [key]: v }).ok, `${id} ${v}: ${JSON.stringify(form(id, { ...rest, [key]: v }).errors)}`);
    for (const v of bad) assert.ok(form(id, { ...rest, [key]: v }).errors[key], `${id} ${v}`);
  }
});
test('limits: lowering cannot raise, raising cannot lower, and the redeem floor holds', () => {
  assert.ok(form('ReservePool.lowerLimits', { mintLimit: '0', redeemLimit: '20000' }).ok);
  assert.ok(form('ReservePool.lowerLimits', { mintLimit: '1000001', redeemLimit: '20000' }).errors.mintLimit);
  assert.ok(form('ReservePool.lowerLimits', { mintLimit: '0', redeemLimit: '19999.999999' }).errors.redeemLimit);
  assert.ok(form('ReservePool.raiseLimits', { mintLimit: '999999', redeemLimit: '1000000' }).errors.mintLimit);
  assert.ok(form('ReservePool.raiseLimits', { mintLimit: '10000000', redeemLimit: '100000000' }).ok);
});
test('tank: free budget stays inside the daily budget; withdrawals use whole rao', () => {
  const ok = { maxGasPrice: '30', maxPerTx: '0.01', dailyBudget: '0.5', dailyFreeBudget: '0.5' };
  assert.ok(form('GasTank.setLimits', ok).ok);
  assert.ok(form('GasTank.setLimits', { ...ok, dailyFreeBudget: '0.500000001' }).errors.dailyFreeBudget);
  assert.ok(form('GasTank.setLimits', { ...ok, maxPerTx: '0.2' }).errors.maxPerTx);
  assert.match(form('GasTank.fund', { amount: '1.0000000001' }).errors._form, /9 位/);
});
test('rate: one hour between updates, and the absolute limits win over the 10% step', () => {
  const s = state();
  s.oracle.rateUpdatedAt = NOW - 3599n;
  assert.match(form('FeeOracle.setRate', { rate: '300' }, s).errors._form, /之后才能再改/);
  s.oracle.rate = 1_000000n;
  assert.deepEqual(rateBounds(s), [1_000000n, 1_100000n]);
  s.oracle.rate = 100_000_000000n;
  assert.equal(rateBounds(s)[1], 100_000_000000n);
});
test('granting: delayed roles need the minimum delay, others may be immediate', () => {
  for (const id of Object.values(ROLE)) {
    const r = form('PetAccessManager.grantRole', { roleId: String(id), account: A(50), executionDelay: '0' });
    assert.equal(Boolean(r.errors.executionDelay), DELAYED_ROLES.has(id), `role ${id}`);
    assert.ok(form('PetAccessManager.grantRole', { roleId: String(id), account: A(50), executionDelay: '1h' }).ok);
  }
});
test('the last admin cannot be revoked; with two it can', () => {
  const text = { roleId: '0', account: A(50) };
  assert.ok(form('PetAccessManager.revokeRole', text).errors._form);
  assert.ok(form('PetAccessManager.revokeRole', text, { ...state(), adminCount: 2n }).ok);
});
test('validators: sorted, strict majority, at least two', () => {
  const list = [A(53), A(51), A(52)].join('\n');
  const r = form('ResultOracle.setValidators', { validators: list, threshold: '2' });
  assert.ok(r.ok);
  assert.deepEqual(r.values.validators, [A(51), A(52), A(53)]);
  for (const t of ['1', '4']) assert.ok(form('ResultOracle.setValidators', { validators: list, threshold: t }).errors.threshold);
  assert.ok(form('ResultOracle.setValidators', { validators: [A(51), A(52), A(53), A(54)].join(' '), threshold: '2' }).errors.threshold);
  assert.ok(!form('ResultOracle.setValidators', { validators: A(51), threshold: '2' }).ok);
});
test('VIP: removal has no expiry, membership needs a future one', () => {
  assert.equal(form('AccountPolicy.setVip', { account: A(50), tier: '0' }).values.expiry, 0n);
  assert.equal(form('AccountPolicy.setVip', { account: A(50), tier: '2', expiry: 'forever' }).values.expiry, MAX_U64);
  assert.ok(!form('AccountPolicy.setVip', { account: A(50), tier: '2', expiry: '2020-01-01T00:00' }).ok);
  assert.ok(!form('AccountPolicy.setVip', { account: A(50), tier: '9', expiry: 'forever' }).ok);
  assert.ok(form('AccountPolicy.setTier', { tier: '0', freePerDay: '3', actionsPerDay: '200', discountBps: '5' }).errors.discountBps);
});
test('a reason is mandatory', () => {
  assert.ok(form('AccountPolicy.blacklist', { account: A(50), reason: ' ' }).errors.reason);
  assert.equal(form('AccountPolicy.blacklist', { account: A(50), reason: 'sanctions' }).values.reason, reasonHash('sanctions'));
});

test('what is shown is decoded from the calldata', () => {
  const a = ACTIONS.get('FeeOracle.setPrice');
  const data = buildCall(a, { op: 1, price: 250000n, freeEligible: false });
  const c = describeCall(addresses, addresses.FeeOracle, data);
  assert.deepEqual(c.rows.map((r) => r.text), ['训练', '0.25 pbUSD', '否']);
  assert.equal(c.signature, 'setPrice(uint8,uint256,bool)');
  const rows = diffRows(c, { price: 50000n, freeEligible: true });
  assert.deepEqual(rows.map((r) => [r.before, r.after, r.changed]), [[null, '训练', null], ['0.05 pbUSD', '0.25 pbUSD', true], ['是', '否', true]]);
  assert.ok(isNoop(diffRows(c, { price: 250000n, freeEligible: false })));
});
test('struct arguments survive the round trip', () => {
  const v = { maxGasPrice: 1n, maxPerTx: 2n, dailyBudget: 4n, dailyFreeBudget: 3n };
  const c = describeCall(addresses, addresses.GasTank, buildCall(ACTIONS.get('GasTank.setLimits'), v));
  assert.deepEqual(c.values, v);
  const t = describeCall(addresses, addresses.AccountPolicy, buildCall(ACTIONS.get('AccountPolicy.setTier'), { tier: 2, freePerDay: 5n, actionsPerDay: 6n, discountBps: 700n }));
  assert.deepEqual(t.rows.map((r) => r.text), ['VIP 2', '5', '6', '7%']);
});
test('unknown targets, unknown functions and trailing bytes are never presented as known', () => {
  const data = encodeFunctionData({ abi: ABI.FeeOracle, functionName: 'setMarkup', args: [5n] });
  assert.equal(describeCall(addresses, A(900), data).known, false);
  assert.equal(describeCall(addresses, addresses.FeeOracle, '0xdeadbeef').known, false);
  assert.equal(describeCall(addresses, addresses.FeeOracle, `${data}00`).known, false);
  assert.equal(describeCall(addresses, addresses.FeeOracle, data).known, true);
});
test('dangerous operations ask for a typed phrase', () => {
  const phrase = (id, v) => dangerOf(ACTIONS.get(id), v)?.phrase ?? null;
  assert.equal(phrase('PetGateway.pause', {}), 'PetGateway');
  assert.equal(phrase('PetAccessManager.grantRole', { roleId: ROLE.ADMIN }), 'ADMIN');
  assert.equal(phrase('PetAccessManager.grantRole', { roleId: ROLE.RATE }), null);
  assert.ok(phrase('PetAccessManager.setTargetFunctionRole', {}));
  assert.ok(phrase('Treasury.withdraw', {}));
});

test('role gating follows the live function table, not a copy in the page', () => {
  const roles = new Map([[ROLE.PRICING, { active: true }]]);
  const fnRoles = { FeeOracle: { setPrice: ROLE.PRICING, setRate: ROLE.RATE } };
  assert.equal(mayUse(ACTIONS.get('FeeOracle.setPrice'), roles, fnRoles), true);
  assert.equal(mayUse(ACTIONS.get('FeeOracle.setRate'), roles, fnRoles), false);
  assert.equal(mayUse(ACTIONS.get('FeeOracle.setRate'), roles, { FeeOracle: { setRate: ROLE.PRICING } }), true);
  assert.equal(mayUse(ACTIONS.get('FeeOracle.setMarkup'), roles, fnRoles), false, 'unknown means no');
  assert.equal(mayUse(ACTIONS.get('PetAccessManager.grantRole'), roles, fnRoles), false);
  assert.equal(mayUse(ACTIONS.get('GasTank.fund'), new Map(), {}), true);
});
test('accessFor: delay, membership and the extra target delay', async () => {
  const chain = { getTargetFunctionRole: () => 2n, canCall: () => [false, 3600], isTargetClosed: () => false, hasRole: () => [true, 3600], getRoleAdmin: () => 0n, getTargetAdminDelay: () => 7200 };
  const read = async (_, fn, args) => chain[fn](...args);
  const call = (o) => ({ contract: 'FeeOracle', fn: 'setPrice', values: {}, address: addresses.FeeOracle, selector: '0x00000000', ...o });
  assert.deepEqual(await accessFor(read, A(50), call()), { open: false, roleId: 2, member: true, closed: false, allowed: true, delay: 3600n });
  assert.equal((await accessFor(read, A(50), call({ contract: 'PetAccessManager', fn: 'setTargetClosed', values: { target: A(1) } }))).delay, 7200n);
  assert.equal((await accessFor(read, A(50), call({ contract: 'PetAccessManager', fn: 'grantRole', values: { roleId: 3 } }))).delay, 3600n);
  chain.canCall = () => [false, 0]; chain.hasRole = () => [false, 0];
  assert.equal((await accessFor(read, A(50), call())).allowed, false);
  assert.equal((await accessFor(read, A(50), call({ contract: 'PetAccessManager', fn: 'grantRole', values: { roleId: 3 } }))).allowed, false);
});

test('deployment files are checked before use', () => {
  const good = { chainId: 945, rpcUrl: 'https://test.chain.opentensor.ai', deployBlock: 1, contracts: addresses };
  assert.equal(parseDeployment(good, 945).deployBlock, 1n);
  assert.throws(() => parseDeployment(good, 31337));
  assert.throws(() => parseDeployment({ ...good, rpcUrl: 'http://evil.example' }, 945), /https/);
  assert.throws(() => parseDeployment({ ...good, contracts: { ...addresses, GasTank: undefined } }, 945), /GasTank/);
  assert.throws(() => parseDeployment({ ...good, contracts: { ...addresses, GasTank: addresses.PbUSD } }, 945), /重复/);
  assert.throws(() => parseDeployment({ ...good, deployBlock: -1 }, 945));
});
