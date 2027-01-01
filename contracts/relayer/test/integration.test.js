// The whole path: signed intent -> HTTP -> relayer process -> real contracts on a private anvil.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { keccak256, parseEventLogs, stringToHex, toFunctionSelector, toFunctionSignature, encodeAbiParameters, concatHex } from 'viem';
import * as abis from '../src/abi.js';
import { QUOTE_GAS } from '../src/gateway.js';
import { KINDS } from '../client.js';
import { ADMIN_ABI, newAccount, sleep, startEnv, unavailable } from './helpers/env.js';

const skip = (await unavailable()) ?? false;
if (skip) console.log(`# SKIPPED: ${skip}`);

const REF = keccak256(stringToHex('pet'));
const REASON = keccak256(stringToHex('test'));
const ONE = 1_000_000n;
let env, sys, relay;

const it = (name, fn) => test(name, { skip, timeout: 120_000 }, fn);

before(async () => {
  if (skip) return;
  env = await startEnv();
  sys = await env.deploy();
  relay = await env.relayer(sys);
  if (!relay.client) throw new Error('the relayer did not start: ' + relay.logs.at(-1));
}, { timeout: 180_000 });
after(async () => { await env?.close(); });

/** Signs an intent with the user's current nonce and a deadline in chain time. */
async function sign(type, signer, fields, { r = relay, s = sys, ...extra } = {}) {
  const user = fields.user ?? signer.address;
  const message = { user, nonce: await s.nonce(user), deadline: (await env.now()) + 600n, ...(type !== 'Claim' && { maxFee: 0n }), ...fields };
  return r.client.sign({ type, signer, message, ...extra });
}
const action = (signer, fields = {}, opts) => sign('Action', signer, { kind: KINDS.Train, ref: REF, ...fields }, opts);

/** Posts, retrying only the one-action-per-second rule. */
async function post(body, r = relay) {
  for (let i = 0; ; i++) {
    try {
      return await r.client.relay(body);
    } catch (e) {
      if (e.code !== 'too_frequent' || i > 30) throw e;
      await sleep(200);
      await env.mine();
    }
  }
}
async function settle(id, r = relay) {
  for (let i = 0; i < 200; i++) {
    const s = await r.client.status(id);
    if (['final', 'failed', 'replaced'].includes(s.state)) return s;
    if (s.state === 'mined') await env.mine();
    await sleep(50);
  }
  throw new Error('did not settle: ' + JSON.stringify(await r.client.status(id)));
}
const rejects = (p, code) => assert.rejects(p, (e) => { assert.equal(e.code, code, e.message); return true; });
const until = async (fn, what) => { for (let i = 0; i < 200; i++) { const v = await fn(); if (v) return v; await sleep(50); } throw new Error('timed out: ' + what); };

async function permitFor(user, value, s = sys, r = relay) {
  return r.client.signPermit({ signer: user, owner: user.address, value, nonce: await s.read('PBUSD', 'nonces', user.address), deadline: (await env.now()) + 600n });
}
const FIRST_EVER = 'first call of a new deployment';
const usage = [];
/** What the relayer spent and got back for one transaction. */
async function economics(txHash, label) {
  const r = await env.rpc.getTransactionReceipt({ hash: txHash });
  const logs = parseEventLogs({ abi: ADMIN_ABI, logs: r.logs });
  const back = logs.find((l) => l.eventName === 'Reimbursed').args;
  const settled = logs.find((l) => l.eventName === 'Settled').args;
  const cost = r.gasUsed * r.effectiveGasPrice;
  usage.push({ label, gasUsed: r.gasUsed, reimbursedGas: back.gasUsed, net: back.amount - cost });
  return { net: back.amount - cost, fee: settled.fee, op: settled.op, reimbursedGas: back.gasUsed, settled };
}

it('the ABI and type strings match the compiled contracts', () => {
  const union = new Set();
  const errors = new Set();
  const files = ['PetGateway', 'IntentVerifier', 'AccountPolicy', 'FeeOracle', 'GasTank', 'DelegationRegistry', 'ReservePool', 'PrizePool', 'ResultOracle', 'PbUSD', 'ActionLedger'];
  for (const f of files) {
    for (const x of env.artifact(`${f}.sol`, f).abi) {
      if (x.type === 'function') union.add(toFunctionSelector(x) + JSON.stringify(x.outputs.map((o) => o.type)));
      if (x.type === 'error') errors.add(toFunctionSignature({ ...x, type: 'function' }));
    }
  }
  for (const [name, abi] of Object.entries(abis)) {
    if (!name.endsWith('Abi') || name === 'errorsAbi') continue;
    for (const f of abi) if (f.type === 'function') assert.ok(union.has(toFunctionSelector(f) + JSON.stringify(f.outputs.map((o) => o.type))), `${name}.${f.name}`);
  }
  for (const e of abis.errorsAbi) assert.ok(errors.has(toFunctionSignature({ ...e, type: 'function' })), `error ${e.name}`);
});

it('a user with no TAO at all completes a free action, and the tank covers the relayer', async () => {
  const user = newAccount();
  const quote = await relay.client.quote({ type: 'Action', user: user.address, kind: '1' });
  assert.deepEqual([quote.free, quote.nonce, quote.freeLeft], [{ maxFee: '0', limited: null }, '0', '3']);
  const sent = await relay.client.submit({ type: 'Action', signer: user, fields: { user: user.address, kind: KINDS.Train, ref: REF } });
  const s = await settle(sent.id);
  assert.deepEqual([s.state, s.success], ['final', true]);
  assert.equal(await env.rpc.getBalance({ address: user.address }), 0n);
  assert.equal(await sys.nonce(user.address), 1n);
  const { logs } = await env.rpc.getTransactionReceipt({ hash: s.txHash });
  const recorded = parseEventLogs({ abi: ADMIN_ABI, eventName: 'ActionRecorded', logs }).filter((l) => l.address.toLowerCase() === sys.at.ACTION_LEDGER.toLowerCase());
  assert.deepEqual(recorded.map((l) => [l.args.user, l.args.signer, l.args.nonce]), [[user.address, user.address, 0n]]);
  const e = await economics(s.txHash, FIRST_EVER);
  assert.equal(e.fee, 0n);
});

it('a duplicate POST, also in parallel, causes one transaction', async () => {
  const user = newAccount();
  const body = await action(user);
  const before = await sys.txCount();
  const answers = await Promise.all(Array.from({ length: 6 }, () => relay.client.relay(body)));
  assert.equal(new Set(answers.map((a) => a.id)).size, 1);
  await economics((await settle(answers[0].id)).txHash, 'free action, new user');
  assert.equal((await relay.client.relay(body)).state, 'final');
  await sleep(200);
  assert.equal(await sys.txCount(), before + 1);
  assert.equal(await sys.nonce(user.address), 1n);
});

it('two different intents with the same nonce, sent together: only one goes on chain', async () => {
  const user = newAccount();
  const before = await sys.txCount();
  const bodies = [await action(user), await action(user, { kind: KINDS.Hatch })];
  const results = await Promise.allSettled(bodies.map((b) => relay.client.relay(b)));
  const ok = results.filter((r) => r.status === 'fulfilled');
  const no = results.filter((r) => r.status === 'rejected');
  assert.deepEqual([ok.length, no.length], [1, 1]);
  assert.ok(['nonce_in_use', 'nonce_mismatch'].includes(no[0].reason.code), no[0].reason.code);
  await settle(ok[0].value.id);
  await rejects(relay.client.relay(bodies[results.indexOf(no[0])]), 'nonce_mismatch');
  assert.equal(await sys.txCount(), before + 1);
});

it('an expired deadline and a tampered field cost no gas', async () => {
  const user = newAccount();
  const before = await sys.txCount();
  await rejects(relay.client.relay(await action(user, { deadline: (await env.now()) - 1n })), 'expired');
  const body = await action(user);
  await rejects(relay.client.relay({ ...body, intent: { ...body.intent, kind: '2' } }), 'session_not_active');
  const transfer = await sign('Transfer', user, { to: newAccount().address, amount: 1n });
  await rejects(relay.client.relay({ ...transfer, intent: { ...transfer.intent, amount: '2' } }), 'invalid_signature');
  assert.equal(await sys.txCount(), before);
});

it('paid actions, transfers and redemptions work from a permit, without TAO, at or below the quoted fee', async () => {
  const user = newAccount();
  const friend = newAccount();
  await sys.givePbUSD(user.address, 100n * ONE);

  let q = await relay.client.quote({ type: 'Action', user: user.address, kind: '3' });
  assert.equal(q.free, null);
  await rejects(relay.client.relay(await action(user, { kind: KINDS.EnergyRefill })), 'free_not_available');
  await rejects(relay.client.relay(await action(user, { kind: KINDS.EnergyRefill, maxFee: BigInt(q.paid.maxFee) })), 'insufficient_allowance');
  await rejects(relay.client.relay(await action(user, { kind: KINDS.EnergyRefill, maxFee: 1n })), 'fee_above_max');
  let s = await settle((await post(await action(user, { kind: KINDS.EnergyRefill, maxFee: BigInt(q.paid.maxFee) }, { permit: await permitFor(user, 100n * ONE) }))).id);
  let e = await economics(s.txHash, 'paid action with permit');
  assert.ok(e.fee > 0n && e.fee <= BigInt(q.paid.fee), `${e.fee} <= ${q.paid.fee}`);
  assert.equal(await sys.pbusd(user.address), 100n * ONE - e.fee);

  q = await relay.client.quote({ type: 'Transfer', user: user.address });
  s = await settle((await post(await sign('Transfer', user, { to: friend.address, amount: 5n * ONE, maxFee: BigInt(q.paid.maxFee) }))).id);
  assert.equal(s.success, true);
  assert.equal(await sys.pbusd(friend.address), 5n * ONE);
  e = await economics(s.txHash, 'transfer');
  assert.ok(e.fee <= BigInt(q.paid.fee), `${e.fee} <= ${q.paid.fee}`);

  q = await relay.client.quote({ type: 'Redeem', user: user.address, amount: String(10n * ONE) });
  assert.equal(q.paid.redeemFee, '30000');
  s = await settle((await post(await sign('Redeem', user, { to: user.address, amount: 10n * ONE, maxFee: BigInt(q.paid.maxFee) }))).id);
  assert.equal(s.success, true);
  assert.equal(await sys.read('MOCK_USD', 'balanceOf', user.address), 9_970_000n);
  e = await economics(s.txHash, 'redeem');
  assert.ok(e.fee <= BigInt(q.paid.fee), `${e.fee} <= ${q.paid.fee}`);

  // The dearest way to make these two calls: a first-time user, with a permit.
  for (const [type, fields, ask, label] of [
    ['Action', { kind: KINDS.Train, ref: REF }, { kind: '1' }, 'paid train, new user, permit'],
    ['Delegate', { key: newAccount().address, kinds: 15n, spendLimit: 1n, expiry: (await env.now()) + 900n }, {}, 'paid delegate, new user, permit'],
  ]) {
    const u = newAccount();
    await sys.givePbUSD(u.address, 10n * ONE);
    q = await relay.client.quote({ type, user: u.address, ...ask });
    const permit = await permitFor(u, 10n * ONE);
    s = await settle((await post(await sign(type, u, { ...fields, maxFee: BigInt(q.paid.maxFee) }, { permit }))).id);
    e = await economics(s.txHash, label);
    assert.ok(e.fee > 0n && e.fee <= BigInt(q.paid.fee), `${label}: ${e.fee} <= ${q.paid.fee}`);
    assert.equal(await sys.pbusd(u.address), 10n * ONE - e.fee);
  }
  assert.equal(await env.rpc.getBalance({ address: user.address }), 0n);
});

async function delegate(user, key, { kinds = 15n, spendLimit = 0n, ttl = 600n } = {}) {
  const body = await sign('Delegate', user, { key: key.address, kinds, spendLimit, expiry: kinds ? (await env.now()) + ttl : 0n });
  const s = await settle((await post(body)).id);
  assert.equal(s.success, true);
  return s;
}

it('a session key acts for its user; wrong kind, over limit, revoked and non-actions are refused', async () => {
  const user = newAccount();
  const key = newAccount();
  const byKey = (f) => action(key, { user: user.address, ...f });
  await rejects(relay.client.relay(await byKey()), 'session_not_active');
  const d = await delegate(user, key, { kinds: 0b1010n, spendLimit: 1n });
  await economics(d.txHash, 'delegate');
  const s = await settle((await post(await byKey())).id);
  assert.equal(s.success, true);
  assert.equal(await sys.nonce(user.address), 2n);
  assert.equal(await sys.nonce(key.address), 0n);
  await economics(s.txHash, 'action by session key');

  await rejects(post(await byKey({ kind: KINDS.Hatch })), 'session_kind_not_allowed');
  await rejects(post(await byKey({ kind: KINDS.EnergyRefill, maxFee: 100n * ONE })), 'session_limit_exceeded');
  await rejects(relay.client.relay(await sign('Transfer', key, { user: user.address, to: key.address, amount: 1n })), 'invalid_signature');
  await sys.write('DELEGATION_REGISTRY', 'revokeSession', [key.address], user);
  await rejects(post(await byKey()), 'session_not_active');
});

it('an expired session key is refused', async () => {
  const user = newAccount();
  const key = newAccount();
  await delegate(user, key, { ttl: 20n });
  await env.req('evm_increaseTime', 25);
  await env.mine();
  await rejects(post(await action(key, { user: user.address })), 'session_not_active');
});

it('a blacklisted user, recipient and session key are refused before gas is spent', async () => {
  const user = newAccount();
  const key = newAccount();
  await delegate(user, key);
  const before = await sys.txCount();

  await sys.write('ACCOUNT_POLICY', 'blacklist', [key.address, REASON]);
  await rejects(post(await action(key, { user: user.address })), 'account_blocked');
  await rejects(relay.client.relay(await sign('Transfer', user, { to: key.address, amount: 1n })), 'account_blocked');
  await rejects(relay.client.quote({ type: 'Action', user: user.address, kind: '1', sessionKey: key.address }), 'account_blocked');
  await sys.write('ACCOUNT_POLICY', 'blacklist', [user.address, REASON]);
  await rejects(post(await action(user)), 'account_blocked');
  await rejects(relay.client.quote({ type: 'Action', user: user.address, kind: '1' }), 'account_blocked');
  assert.equal(await sys.txCount(), before);

  await sys.write('ACCOUNT_POLICY', 'unblacklist', [user.address, REASON]);
  // The key is still blacklisted, and the user can still revoke it.
  await delegate(user, key, { kinds: 0n });
});

it('a VIP quote shows the tier quota and discount, and the charge matches it', async () => {
  const vip = newAccount();
  const plain = newAccount();
  const ask = (user, kind) => relay.client.quote({ type: 'Action', user: user.address, kind });
  await sys.write('ACCOUNT_POLICY', 'setVip', [vip.address, 1, (await env.now()) + 86_400n * 30n]);
  const [v, p] = [await ask(vip, '3'), await ask(plain, '3')];
  assert.deepEqual([v.tier, v.discountBps, v.freeLeft, v.actionsLeft], [1, '2000', '10', '500']);
  assert.deepEqual([p.tier, p.discountBps, p.freeLeft], [0, '0', '3']);
  assert.ok(BigInt(v.paid.fee) < BigInt(p.paid.fee), `${v.paid.fee} < ${p.paid.fee}`);

  await sys.write('ACCOUNT_POLICY', 'setVip', [vip.address, 3, (await env.now()) + 86_400n * 30n]);
  const top = await ask(vip, '3');
  assert.deepEqual([top.tier, top.paid.fee, top.paid.maxFee, top.discountBps], [3, '0', '1', '10000']);
  const s = await settle((await post(await action(vip, { kind: KINDS.EnergyRefill, maxFee: BigInt(top.paid.maxFee) }))).id);
  const e = await economics(s.txHash, 'VIP tier 3 paid kind');
  assert.deepEqual([e.fee, e.settled.subsidised], [0n, true]);
});

it('a prize is claimed without TAO, once', async () => {
  const user = newAccount();
  const round = 7n;
  await sys.givePbUSD(sys.deployer.address, 50n * ONE);
  await sys.write('PBUSD', 'approve', [sys.at.PRIZE_POOL, 50n * ONE]);
  await sys.write('PRIZE_POOL', 'fund', [round, 50n * ONE]);
  const leaf = await sys.read('PRIZE_POOL', 'leafOf', round, user.address, 20n * ONE);
  assert.equal(leaf, keccak256(keccak256(encodeAbiParameters(['uint256', 'address', 'uint256', 'address', 'uint256'].map((type) => ({ type })),
    [31337n, sys.at.PRIZE_POOL, round, user.address, 20n * ONE]))));
  const other = keccak256('0x01');
  const root = keccak256(concatHex([leaf, other].sort()));
  const typed = { domain: { name: 'ProveOrBreakResults', version: '1', chainId: 31337, verifyingContract: sys.at.RESULT_ORACLE },
    types: { Result: [{ name: 'round', type: 'uint256' }, { name: 'root', type: 'bytes32' }, { name: 'total', type: 'uint256' }] },
    primaryType: 'Result', message: { round, root, total: 50n * ONE } };
  const ordered = [...sys.validators].sort((a, b) => (a.address.toLowerCase() < b.address.toLowerCase() ? -1 : 1));
  await sys.write('RESULT_ORACLE', 'submitResult', [round, root, 50n * ONE, await Promise.all(ordered.map((v) => v.signTypedData(typed)))]);

  const claim = () => sign('Claim', user, { to: user.address, round, amount: 20n * ONE }, { proof: [other] });
  await rejects(relay.client.relay(await claim()), 'result_not_final');
  await env.req('evm_increaseTime', 3601);
  await env.mine();
  await rejects(relay.client.relay({ ...(await claim()), proof: [REF] }), 'invalid_proof');
  const s = await settle((await relay.client.relay(await claim())).id);
  assert.equal(s.success, true);
  await economics(s.txHash, 'claim');
  assert.equal(await sys.pbusd(user.address), 20n * ONE);
  await rejects(relay.client.relay(await claim()), 'already_claimed');
});

async function withoutMining(fn) {
  await env.req('evm_setAutomine', false);
  try { await fn(); } finally { await env.req('evm_setAutomine', true); }
}
const submitted = (id, r = relay) => until(async () => { const s = await r.client.status(id); return s.state === 'submitted' && s; }, 'submitted');

it('killed between submit and receipt, mined while down: the restart finds it and sends nothing', async () => {
  const user = newAccount();
  const body = await action(user);
  const before = await sys.txCount();
  await withoutMining(async () => {
    const { id } = await relay.client.relay(body);
    const { txHash } = await submitted(id);
    await relay.kill();
    await env.mine();
    relay = await env.relayer(sys);
    const s = await settle(id);
    assert.deepEqual([s.state, s.txHash], ['final', txHash]);
    assert.equal((await relay.client.relay(body)).state, 'final');
  });
  await sleep(200);
  assert.equal(await sys.txCount(), before + 1);
  assert.equal(await sys.nonce(user.address), 1n);
});

it('killed, and the node forgot the transaction: the restart sends the identical one', async () => {
  const user = newAccount();
  const body = await action(user);
  const before = await sys.txCount();
  await withoutMining(async () => {
    const { id } = await relay.client.relay(body);
    const { txHash } = await submitted(id);
    await relay.kill();
    await env.req('anvil_dropTransaction', txHash);
    assert.equal(await env.rpc.getTransactionCount({ address: sys.relayer.address, blockTag: 'pending' }), before);
    relay = await env.relayer(sys);
    await until(async () => (await env.rpc.getTransactionCount({ address: sys.relayer.address, blockTag: 'pending' })) === before + 1, 'rebroadcast');
    await env.mine();
    const s = await settle(id);
    assert.deepEqual([s.state, s.txHash], ['final', txHash]);
  });
  assert.equal(await sys.txCount(), before + 1);
});

it('a real reorg: the intent goes back, is sent again and becomes final once', async () => {
  const user = newAccount();
  await relay.stop();
  relay = await env.relayer(sys, { CONFIRMATIONS: '4', REBROADCAST_MS: '100' });
  const { id } = await relay.client.relay(await action(user));
  await until(async () => (await relay.client.status(id)).state === 'mined', 'mined');
  await env.req('evm_setAutomine', false);
  await env.req('anvil_reorg', 1, []);
  assert.equal(await sys.nonce(user.address), 0n);
  await until(async () => (await relay.client.status(id)).reason === 'reorged', 'reorg noticed');
  await env.req('evm_setAutomine', true);
  await env.mine();
  const s = await settle(id);
  assert.deepEqual([s.state, s.success], ['final', true]);
  assert.equal(await sys.nonce(user.address), 1n);
});

it('a stuck transaction is replaced at a higher fee on the same nonce', async () => {
  const user = newAccount();
  await relay.stop();
  relay = await env.relayer(sys, { STUCK_MS: '300' });
  const before = await sys.txCount();
  await withoutMining(async () => {
    const { id } = await relay.client.relay(await action(user));
    const first = (await submitted(id)).txHash;
    await until(async () => (await relay.client.status(id)).txHash !== first, 'replacement').catch((e) => { throw new Error(e.message + relay.logs.slice(-5).join('\n')); });
    await env.mine();
    const s = await settle(id);
    assert.equal(s.state, 'final');
    assert.notEqual(s.txHash, first);
  });
  assert.equal(await sys.txCount(), before + 1);
  await relay.stop();
  relay = await env.relayer(sys);
});

it('the relayer refuses the wrong chain and a second copy on one database', async () => {
  const wrong = await env.relayer(sys, { CHAIN_ID: '945', db: join(env.dir, 'wrong.db') });
  assert.equal(wrong.exitCode, 1);
  assert.match(wrong.logs.join(), /serves chain 31337/);
  const second = await env.relayer(sys);
  assert.equal(second.exitCode, 1);
  assert.match(second.logs.join(), /in use by another process/);
});

it('the tank budget runs out: refused before gas, for VIPs too, and health turns red', async () => {
  // Room for one action (about 0.0024 TAO at 10 gwei), not for two.
  const s = await env.deploy({ TANK_DAILY_BUDGET: '4000000000000000', TANK_DAILY_FREE_BUDGET: '4000000000000000', TANK_MAX_PER_TX: '4000000000000000' });
  const r = await env.relayer(s);
  const o = { s, r };
  assert.equal((await r.client.health()).ok, true);
  await settle((await post(await action(newAccount(), {}, o), r)).id, r);
  const before = await s.txCount();
  const vip = newAccount();
  await s.write('ACCOUNT_POLICY', 'setVip', [vip.address, 3, (await env.now()) + 86_400n]);
  for (const user of [newAccount(), vip]) {
    await assert.rejects(post(await action(user, {}, o), r), (e) => {
      assert.ok(['tank_budget_exhausted', 'free_not_available'].includes(e.code), e.code);
      return true;
    });
  }
  await s.givePbUSD(vip.address, 100n * ONE);
  const h = await until(async () => { const x = await r.client.health(); return !x.ok && x; }, 'health turns red');
  assert.equal(h.tankReady, false);
  const paid = await action(vip, { maxFee: 50n * ONE }, { ...o, permit: await permitFor(vip, 100n * ONE, s, r) });
  await rejects(post(paid, r), 'tank_budget_exhausted');
  assert.equal(await s.txCount(), before);
  await r.stop();

  // Same key, other gateway: the old database must not be reused.
  const moved = { ...s, at: { ...s.at, PET_GATEWAY: sys.at.PET_GATEWAY } };
  const other = await env.relayer(moved);
  assert.equal(other.exitCode, 1);
  assert.match(other.logs.join(), /different gateway/);
});

it('paused modules: ordinary actions stop while VIPs go on, then the gateway stops everybody', async () => {
  const user = newAccount();
  const vip = newAccount();
  await sys.write('ACCOUNT_POLICY', 'setVip', [vip.address, 2, (await env.now()) + 86_400n]);
  const before = await sys.txCount();
  await sys.write('ACCOUNT_POLICY', 'pause');
  await rejects(post(await action(user)), 'paused');
  await settle((await post(await action(vip))).id);
  assert.equal(await sys.txCount(), before + 1);
  await sys.write('PET_GATEWAY', 'pause');
  await rejects(post(await action(vip)), 'paused');
  const h = await until(async () => { const x = await relay.client.health(); return x.paused && x; }, 'health shows the pause');
  assert.deepEqual([h.ok, h.actionsPaused], [false, true]);
  assert.equal(await sys.txCount(), before + 1);
});

it('a stale rate turns health red', async () => {
  await env.req('evm_increaseTime', 86_401);
  await env.mine();
  await sleep(2_100);
  const h = await until(async () => { const x = await relay.client.health(); return !x.rateFresh && x; }, 'stale rate');
  assert.equal(h.ok, false);
  await rejects(relay.client.quote({ type: 'Transfer', user: newAccount().address }), 'rate_stale');
});

it('free limits: many fresh accounts on one IP, paid work goes on, a restart changes nothing, a new day does', async () => {
  const s = await env.deploy();
  const limits = { FREE_PER_IP_PER_DAY: '3', FREE_HOURLY_SHARE_PCT: '100' };
  let r = await env.relayer(s, limits);
  const fresh = async (fields) => action(newAccount(), fields, { s, r });
  const bodies = await Promise.all(Array.from({ length: 8 }, () => fresh()));
  const results = await Promise.allSettled(bodies.map((b) => r.client.relay(b)));
  const ok = results.filter((x) => x.status === 'fulfilled');
  assert.equal(ok.length, 3);
  for (const x of results) if (x.reason) assert.deepEqual([x.reason.status, x.reason.code, x.reason.scope], [429, 'free_limit_reached', 'ip']);
  for (const x of ok) assert.equal((await settle(x.value.id, r)).success, true);
  assert.equal(await s.txCount(), 3);

  // A funded account on the same IP can still pay for what the contract charges.
  const payer = newAccount();
  await s.givePbUSD(payer.address, 50n * ONE);
  const q = await r.client.quote({ type: 'Action', user: payer.address, kind: '3' });
  assert.equal(q.paid.limited, null);
  const paid = await settle((await post(await action(payer, { kind: KINDS.EnergyRefill, maxFee: BigInt(q.paid.maxFee) }, { s, r, permit: await permitFor(payer, 50n * ONE, s, r) }), r)).id, r);
  assert.equal(paid.success, true);
  // The same account may pay for a Train instead, when asked to, and keeps its free quota.
  const train = { type: 'Action', signer: payer, fields: { user: payer.address, kind: KINDS.Train, ref: REF } };
  const [balance, freeBudget] = [await s.pbusd(payer.address), (await r.client.health()).freeBudgetLeft];
  const limited = await r.client.submit(train).then(() => assert.fail('was sent'), (e) => e);
  assert.deepEqual([limited.code, limited.scope, limited.paidAvailable], ['free_limit_reached', 'ip', true]);
  assert.equal(await s.nonce(payer.address), 1n);
  // The earlier tests moved this chain's clock ahead of ours.
  const t = await settle((await r.client.submit({ ...train, pay: 'paid', deadline: (await env.now()) + 600n })).id, r);
  assert.equal(t.success, true);
  assert.ok(await s.pbusd(payer.address) < balance);
  const later = await r.client.quote({ type: 'Action', user: payer.address, kind: '1' });
  assert.deepEqual([later.freeLeft, later.free.limited.scope], ['3', 'ip']);
  await sleep(2_100); // health is cached for two seconds
  assert.equal((await r.client.health()).freeBudgetLeft, freeBudget);

  // VIPs are outside the per-IP cap.
  const vip = newAccount();
  await s.write('ACCOUNT_POLICY', 'setVip', [vip.address, 1, (await env.now()) + 86_400n * 30n]);
  assert.equal((await settle((await r.client.relay(await action(vip, {}, { s, r }))).id, r)).success, true);

  await r.kill();
  r = await env.relayer(s, limits);
  await rejects(r.client.relay(await fresh()), 'free_limit_reached');

  const now = Number(await env.now());
  await env.req('evm_increaseTime', 86_400 - (now % 86_400) + 5);
  await env.mine();
  assert.equal((await settle((await r.client.relay(await fresh())).id, r)).success, true);
  await r.stop();
});

it('the key never appears in the relayer\'s output, and SIGTERM stops it cleanly', async () => {
  const code = await relay.stop();
  assert.equal(code, 0);
  assert.doesNotMatch(relay.logs.join('\n'), new RegExp(sys.relayer.key.slice(2), 'i'));
});

const OPS = { 'free action, new user': 1, 'paid action with permit': 3, transfer: 4, redeem: 5, delegate: 6, claim: 7, 'action by session key': 1 };

it('gas accounting: the tank repays what each call costs, within 1%, and quotes are not too low', () => {
  assert.equal(usage.length, 11);
  for (const u of usage) console.log(`# ${u.label}: used ${u.gasUsed}, reimbursed ${u.reimbursedGas}`);
  for (const u of usage) {
    const off = u.reimbursedGas - u.gasUsed;
    // The very first call also creates the tank's spending record, once in the life of a deployment.
    if (u.label === FIRST_EVER) assert.ok(off < 0n && -off < 20_000n, `${u.label}: ${off}`);
    else assert.ok((off < 0n ? -off : off) * 100n <= u.gasUsed, `${u.label}: ${off} of ${u.gasUsed}`);
    if (u.label in OPS) assert.ok(QUOTE_GAS[OPS[u.label]] >= u.reimbursedGas, `${u.label}: quoted ${QUOTE_GAS[OPS[u.label]]}, charged ${u.reimbursedGas}`);
  }
});
