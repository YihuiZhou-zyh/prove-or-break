import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeErrorResult, hashDomain, parseSignature, serializeSignature } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { Store } from '../src/store.js';
import { Engine } from '../src/engine.js';
import { createGateway, revertData } from '../src/gateway.js';
import { createService } from '../src/service.js';
import { errorsAbi, gatewayAbi } from '../src/abi.js';
import { silentLogger } from '../src/log.js';
import { createRelayerClient, KINDS, RelayerError } from '../client.js';
import { FakeChain } from './helpers/fake-chain.js';

const at = (n) => `0x${String(n).padStart(40, '0')}`;
const addresses = { gateway: at(11), verifier: at(12), policy: at(13), feeOracle: at(14), tank: at(15), delegations: at(16), pool: at(17) };
const REF = `0x${'ab'.repeat(32)}`;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const account = () => privateKeyToAccount(generatePrivateKey());

/** The real gateway adapter and service over scripted contract state. */
function setup(over = {}) {
  const chain = new FakeChain();
  const c = { nonce: 0n, tier: 0, free: 3n, blocked: new Set(), sessions: {}, budget: [10n ** 18n, 10n ** 18n], tankBalance: 10n ** 19n,
    limits: { maxGasPrice: 10n ** 11n, maxPerTx: 10n ** 17n, dailyFreeBudget: 10n ** 18n }, revert: null, canSubsidise: true, fee: null, subsidised: false, stale: false, rpcDown: false, simulated: 0 };
  const views = {
    nonces: () => c.nonce, tierOf: () => c.tier, isBlacklisted: (a) => c.blocked.has(a), limits: () => c.limits,
    tierConfig: (t) => ({ discountBps: t ? 5000 : 0 }), remainingToday: () => [20n, c.free], budgetLeft: () => c.budget,
    canSubsidise: () => c.canSubsidise, priceOf: () => [1000n, true], session: (u, k) => c.sessions[k] ?? { remaining: 0n, expiry: 0n, kinds: 0 },
    quote: (op, gas, discount, sub) => {
      if (c.stale) throw Object.assign(new Error('revert'), { code: 3, data: encodeErrorResult({ abi: errorsAbi, errorName: 'RateStale', args: [1n] }) });
      return [c.fee ?? 1000n * (10000n - discount) / 10000n, sub && c.subsidised];
    },
    redeemFee: (a) => (a * 3n + 999n) / 1000n,
  };
  chain.client = {
    readContract: async ({ functionName, args }) => {
      if (c.rpcDown) throw new Error('fetch failed https://rpc.example/secret');
      return views[functionName](...args);
    },
    getBalance: async () => c.tankBalance,
    request: async ({ method }) => {
      c.simulated++;
      if (c.revert) {
        const data = encodeErrorResult({ abi: errorsAbi, errorName: c.revert[0], args: c.revert.slice(1) });
        throw Object.assign(new Error('VM Exception while processing transaction: revert'), { code: -32603, data });
      }
      return method === 'eth_estimateGas' ? '0x493e0' : '0x';
    },
  };
  const config = { chainId: 31337, confirmations: 2, pollMs: 1000, stuckMs: 60_000, rebroadcastMs: 20_000, maxInFlight: 8, maxQueued: 3,
    maxGasPrice: 2n * 10n ** 11n, priorityFee: 10n ** 9n, minRelayerBalance: 0n, minDeadlineSec: 30, maxDeadlineSec: 3600, sendMarginSec: 2, maxRevertsPerDay: 2,
    freePerIpPerDay: 1000, freeHourlySharePct: 100,
    userLimit: { capacity: 3, refillPerSec: 0.001 }, ...over };
  const relayer = account();
  const store = new Store(':memory:');
  const gateway = createGateway({ chain, addresses, chainId: 31337, relayer: relayer.address, config });
  const engine = new Engine({ store, chain, gateway, account: relayer, config, log: silentLogger });
  const raw = createService({ store, engine, gateway, chain, config, log: silentLogger });
  const service = { ...raw, relay: (b, ip = '198.51.100.1') => raw.relay(b, { ip }), quote: (b, ip = '198.51.100.1') => raw.quote(b, { ip }) };
  const client = createRelayerClient({ url: 'http://x', chainId: 31337, verifier: addresses.verifier, gateway: addresses.gateway, token: at(18) });
  const user = account();
  const action = (fields = {}, signer = user) => client.sign({ type: 'Action', signer, message: {
    user: user.address, kind: KINDS.Train, ref: REF, maxFee: 1000n, nonce: c.nonce, deadline: BigInt(chain.now + 600), ...fields } });
  return { chain, c, store, engine, service, client, user, action };
}
const code = (c) => (e) => { assert.equal(e.code, c); return true; };

test('a duplicate POST returns the same record and causes one transaction', async () => {
  const s = setup();
  const body = await s.action();
  const [a, b] = await Promise.all([s.service.relay(body), s.service.relay(body)]);
  await s.engine.tick();
  const again = await s.service.relay(body);
  assert.equal(a.body.id, b.body.id);
  assert.equal(again.status, 200);
  assert.equal(again.body.state, 'submitted');
  assert.equal(s.chain.sent.length, 1);
});

test('two different intents with the same nonce sent together: exactly one is accepted', async () => {
  const s = setup();
  const bodies = await Promise.all([s.action(), s.action({ kind: KINDS.Enter })]);
  const results = await Promise.allSettled(bodies.map((b) => s.service.relay(b)));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'nonce_in_use');
  await s.engine.tick();
  assert.equal(s.chain.sent.length, 1);
});

test('every tampered field is refused before anything is simulated', async () => {
  const s = setup();
  const other = account();
  const good = await s.client.sign({ type: 'Transfer', signer: s.user, message: { user: s.user.address, to: other.address, amount: 5n, maxFee: 1n, nonce: 0n, deadline: BigInt(s.chain.now + 600) } });
  for (const change of [{ amount: '6' }, { to: account().address }, { maxFee: '2' }, { user: other.address }, { deadline: String(s.chain.now + 601) }, { nonce: '1' }]) {
    await assert.rejects(s.service.relay({ ...good, intent: { ...good.intent, ...change } }), code('invalid_signature'), JSON.stringify(change));
  }
  const action = await s.action();
  await assert.rejects(s.service.relay({ ...action, intent: { ...action.intent, maxFee: '999999' } }), code('session_not_active'));
  assert.equal(s.c.simulated, 0);
});

test('a malleable signature is refused', async () => {
  const s = setup();
  const body = await s.action();
  const { r, s: sv, yParity } = parseSignature(body.signature);
  const twin = serializeSignature({ r, s: `0x${(N - BigInt(sv)).toString(16).padStart(64, '0')}`, yParity: yParity ? 0 : 1 });
  await assert.rejects(s.service.relay({ ...body, signature: twin }), code('invalid_signature'));
});

test('expired, nearly expired and far-off deadlines are refused', async () => {
  const s = setup();
  await assert.rejects(s.service.relay(await s.action({ deadline: BigInt(s.chain.now - 1) })), code('expired'));
  await assert.rejects(s.service.relay(await s.action({ deadline: BigInt(s.chain.now + 5) })), code('expired'));
  await assert.rejects(s.service.relay(await s.action({ deadline: BigInt(s.chain.now + 99_999) })), code('deadline_too_far'));
});

test('schemas are strict', async () => {
  const s = setup();
  const good = await s.action();
  const cases = [null, [], 'x', {}, { ...good, extra: 1 }, { ...good, type: '__proto__' }, { ...good, type: 'CancelNonces' }, { ...good, type: 'setVip' },
    { ...good, signature: good.signature + '00' }, { ...good, signature: good.signature.slice(0, 130) }, { ...good, proof: [] },
    { ...good, intent: { ...good.intent, kind: '4' } }, { ...good, intent: { ...good.intent, nonce: 0 } }, { ...good, intent: { ...good.intent, nonce: '00' } },
    { ...good, intent: { ...good.intent, maxFee: (2n ** 256n).toString() } }, { ...good, intent: { ...good.intent, user: at(0) } },
    { ...good, intent: { ...good.intent, extra: '1' } }, { ...good, permit: { value: '1' } }];
  for (const body of cases) await assert.rejects(s.service.relay(body), code('invalid_request'), JSON.stringify(body));
  await assert.rejects(s.service.status('../../etc'), code('invalid_id'));
});

test('blacklisted users, recipients and session keys are refused before simulation', async () => {
  const s = setup();
  const key = account();
  s.c.sessions[key.address] = { remaining: 10n, expiry: BigInt(s.chain.now + 999), kinds: 15 };
  const byKey = await s.action({}, key);
  s.c.blocked = new Set([key.address]);
  await assert.rejects(s.service.relay(byKey), code('account_blocked'));
  s.c.blocked = new Set([s.user.address]);
  await assert.rejects(s.service.relay(await s.action()), code('account_blocked'));
  await assert.rejects(s.service.quote({ type: 'Action', user: s.user.address, kind: '1' }), code('account_blocked'));
  const to = account().address;
  s.c.blocked = new Set([to]);
  const transfer = await s.client.sign({ type: 'Transfer', signer: s.user, message: { user: s.user.address, to, amount: 5n, maxFee: 1n, nonce: 0n, deadline: BigInt(s.chain.now + 600) } });
  await assert.rejects(s.service.relay(transfer), code('account_blocked'));
  assert.equal(s.c.simulated, 0);
  const revoke = await s.client.sign({ type: 'Delegate', signer: s.user, message: { user: s.user.address, key: to, kinds: 0n, spendLimit: 0n, expiry: 0n, maxFee: 0n, nonce: 0n, deadline: BigInt(s.chain.now + 600) } });
  assert.equal((await s.service.relay(revoke)).status, 202);
});

test('session keys: active works; unknown, expired, wrong kind, over limit and non-actions do not', async () => {
  const s = setup();
  const key = account();
  await assert.rejects(s.service.relay(await s.action({}, key)), code('session_not_active'));
  s.c.sessions[key.address] = { remaining: 10n, expiry: BigInt(s.chain.now - 1), kinds: 15 };
  await assert.rejects(s.service.relay(await s.action({}, key)), code('session_not_active'));
  s.c.sessions[key.address] = { remaining: 10n, expiry: BigInt(s.chain.now + 999), kinds: 1 };
  await assert.rejects(s.service.relay(await s.action({}, key)), code('session_kind_not_allowed'));
  s.c.sessions[key.address].kinds = 15;
  s.c.revert = ['SessionLimitExceeded', s.user.address, key.address, 10n, 1000n];
  await assert.rejects(s.service.relay(await s.action({}, key)), code('session_limit_exceeded'));
  s.c.revert = null;
  const redeem = await s.client.sign({ type: 'Redeem', signer: key, message: { user: s.user.address, to: key.address, amount: 5n, maxFee: 1n, nonce: 0n, deadline: BigInt(s.chain.now + 600) } });
  await assert.rejects(s.service.relay(redeem), code('invalid_signature'));
  assert.equal((await s.service.relay(await s.action({}, key))).status, 202);
});

test('quotes follow the contracts: free and paid offers, VIP discount, redemption fee', async () => {
  const s = setup();
  const ask = async (extra) => (await s.service.quote({ type: 'Action', user: s.user.address, kind: '1', ...extra })).body;
  const paid = (fee, redeemFee = 0n, maxFee = (fee * 12n) / 10n + redeemFee) => ({ fee, redeemFee, maxFee, limited: null });
  let q = await ask();
  assert.deepEqual([q.free, q.paid, q.freeLeft], [{ maxFee: 0n, limited: null }, paid(1000n), 3n]);
  s.c.free = 0n;
  q = await ask();
  assert.deepEqual([q.free, q.paid], [null, paid(1000n)]);
  s.c.free = 3n;
  s.c.canSubsidise = false;
  assert.equal((await ask()).free, null);
  s.c.canSubsidise = true;
  s.c.tier = 2;
  q = await ask();
  assert.deepEqual([q.tier, q.discountBps, q.paid], [2, 5000n, paid(500n)]);
  s.c.fee = 0n; // a full discount still has to be signed as paid
  assert.equal((await ask()).paid.maxFee, 1n);
  s.c.fee = null;
  const r = (await s.service.quote({ type: 'Redeem', user: s.user.address, amount: '1000' })).body;
  assert.deepEqual([r.discountBps, r.free, r.paid], [0n, null, paid(1000n, 3n)]);
  await assert.rejects(s.service.quote({ type: 'Redeem', user: s.user.address, amount: '1', sessionKey: at(5) }), code('session_key_not_allowed'));
});

test('a stale rate leaves free actions available and stops paid ones', async () => {
  const s = setup();
  s.c.stale = true;
  const q = (await s.service.quote({ type: 'Action', user: s.user.address, kind: '1' })).body;
  assert.deepEqual([q.free, q.paid], [{ maxFee: 0n, limited: null }, null]);
  await assert.rejects(s.service.quote({ type: 'Transfer', user: s.user.address }), code('rate_stale'));
  assert.equal((await s.service.relay(await s.action({ maxFee: 0n }))).status, 202);
});

test('the per-address limit counts only authorised intents, and VIPs skip it', async () => {
  const s = setup();
  s.c.revert = ['OrdinaryActionsPaused'];
  const stranger = account();
  for (let i = 0; i < 5; i++) await assert.rejects(s.service.relay(await s.action({ maxFee: BigInt(i) }, stranger)), code('session_not_active'));
  for (let i = 0; i < 3; i++) await assert.rejects(s.service.relay(await s.action({ maxFee: BigInt(i) })), code('paused'));
  await assert.rejects(s.service.relay(await s.action()), code('rate_limited'));
  s.c.tier = 1;
  await assert.rejects(s.service.relay(await s.action()), code('paused'));
});

test('tank budget, tank balance and pending reservations are checked, for VIPs as well', async () => {
  for (const tier of [0, 3]) {
    const s = setup();
    s.c.tier = tier;
    s.c.budget = [1n, 1n];
    await assert.rejects(s.service.relay(await s.action()), code('tank_budget_exhausted'));
    s.c.budget = [10n ** 18n, 10n ** 18n];
    s.c.tankBalance = 1n;
    await assert.rejects(s.service.relay(await s.action()), code('tank_budget_exhausted'));
    s.c.limits = { ...s.c.limits, maxPerTx: 1n };
    await assert.rejects(s.service.relay(await s.action()), code('unprofitable'));
    assert.equal(s.chain.sent.length, 0);
  }
  const s = setup();
  s.c.budget = [5n * 10n ** 15n, 5n * 10n ** 15n]; // one transaction costs 300k gas x 13.5 gwei
  await s.service.relay(await s.action());
  await s.engine.tick();
  assert.equal(s.chain.sent.length, 1);
  s.user = account();
  const second = await s.client.sign({ type: 'Action', signer: s.user, message: { user: s.user.address, kind: 1, ref: REF, maxFee: 1000n, nonce: 0n, deadline: BigInt(s.chain.now + 600) } });
  await assert.rejects(s.service.relay(second), code('tank_budget_exhausted'));
});

test('a user whose transactions keep reverting on chain is refused for a day', async () => {
  const s = setup({ confirmations: 1 });
  for (let i = 0; i < 2; i++) {
    await s.service.relay(await s.action({ maxFee: BigInt(i) }));
    await s.engine.tick();
    s.chain.mine({ success: () => false });
    await s.engine.tick();
  }
  await assert.rejects(s.service.relay(await s.action()), code('too_many_reverts'));
});

test('fresh accounts on one IP run out of free actions; paying for the same action and claims go on', async () => {
  const s = setup({ freePerIpPerDay: 2 });
  const ip = '203.0.113.7';
  const as = (user, fields = {}) => s.client.sign({ type: 'Action', signer: user, message: {
    user: user.address, kind: KINDS.Train, ref: REF, maxFee: 0n, nonce: 0n, deadline: BigInt(s.chain.now + 600), ...fields } });
  const first = await as(account());
  await s.service.relay(first, ip);
  await s.service.relay(await as(account()), ip);
  const late = account();
  await assert.rejects(s.service.relay(await as(late), ip), (e) => {
    assert.deepEqual([e.status, e.code, e.extra.scope, e.extra.paidAvailable], [429, 'free_limit_reached', 'ip', true]);
    return e.extra.retryAfter > 0;
  });
  const ask = async (from) => (await s.service.quote({ type: 'Action', user: late.address, kind: '1' }, from)).body;
  let q = await ask(ip);
  assert.deepEqual([q.free.limited.scope, q.paid.limited, q.paid.fee], ['ip', null, 1000n]);
  assert.equal((await ask('203.0.113.8')).free.limited, null);
  // The same intent again is still recognised.
  assert.equal((await s.service.relay(first, ip)).status, 200);

  await s.engine.tick();
  assert.equal((await s.service.relay(await as(late, { maxFee: 1000n }), ip)).status, 202);
  const winner = account();
  const claim = await s.client.sign({ type: 'Claim', signer: winner, proof: [], message: { user: winner.address, to: winner.address, round: 1n, amount: 1n, nonce: 0n, deadline: BigInt(s.chain.now + 600) } });
  assert.equal((await s.service.relay(claim, ip)).status, 202);
});

test('paid actions do not use up the free limits', async () => {
  const s = setup({ freePerIpPerDay: 1, maxQueued: 50 });
  for (let i = 0; i < 4; i++) { const u = account(); await s.service.relay(await s.action({ user: u.address }, u)); }
  const u = account();
  assert.equal((await s.service.relay(await s.action({ user: u.address, maxFee: 0n }, u))).status, 202);
});

test('VIPs skip the per-IP free cap but share the hourly one, also for a discount the tank pays', async () => {
  // 2% of the 1 TAO test budget: room for four sponsored calls of 0.00405 TAO an hour.
  const s = setup({ freePerIpPerDay: 1, freeHourlySharePct: 2, maxQueued: 50 });
  s.c.tier = 3;
  const go = async (fields) => { const u = account(); return s.service.relay(await s.action({ user: u.address, ...fields }, u)); };
  await go({ maxFee: 0n }); await go({ maxFee: 0n });
  Object.assign(s.c, { fee: 0n, subsidised: true });
  await go({ maxFee: 1n }); await go({ maxFee: 1n });
  const q = (await s.service.quote({ type: 'Action', user: s.user.address, kind: '3' })).body;
  assert.deepEqual([q.free.limited.scope, q.paid.limited.scope], ['hour', 'hour']);
  await assert.rejects(go({ maxFee: 0n }), (e) => e.extra.scope === 'hour' && e.extra.paidAvailable === true);
  await assert.rejects(go({ maxFee: 1n }), (e) => e.extra.scope === 'hour' && e.extra.paidAvailable === false);
  s.c.subsidised = false;
  assert.equal((await go({ maxFee: 1n })).status, 202);
});

test('parallel requests from fresh accounts cannot overshoot either limit', async () => {
  for (const [over, ipOf, allowed] of [
    [{ freePerIpPerDay: 2 }, () => 'one', 2],
    // 300k gas at 13.5 gwei is 0.00405 TAO; 1% of the 1 TAO test budget has room for two.
    [{ freeHourlySharePct: 1 }, (i) => `ip${i}`, 2],
  ]) {
    const s = setup({ maxQueued: 50, ...over });
    const bodies = await Promise.all(Array.from({ length: 8 }, () => { const u = account(); return s.action({ user: u.address, maxFee: 0n }, u); }));
    const results = await Promise.allSettled(bodies.map((b, i) => s.service.relay(b, ipOf(i))));
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, allowed);
    for (const r of results) if (r.reason) assert.equal(r.reason.code, 'free_limit_reached');
  }
});

test('RPC failures are reported without details', async () => {
  const s = setup();
  s.c.rpcDown = true;
  await assert.rejects(s.service.relay(await s.action()), (e) => e.code === 'chain_unavailable' && !/rpc\.example/.test(e.message));
});

test('revert data is found in every shape nodes use, and RPC errors are not mistaken for reverts', () => {
  assert.equal(revertData({ cause: { code: 3, data: '0xdeadbeef' } }), '0xdeadbeef');
  assert.equal(revertData({ data: { data: '0xdeadbeef' } }), '0xdeadbeef');
  assert.equal(revertData({ code: -32603, message: 'VM Exception while processing transaction: revert', data: '0x' }), '0x');
  assert.equal(revertData(new Error('fetch failed')), null);
});

test('client: an EIP-1193 wallet gets complete typed data and produces the same signature as viem', async () => {
  const s = setup();
  const message = { user: s.user.address, kind: 1, ref: REF, maxFee: 2n ** 200n, nonce: 0n, deadline: 99n };
  const provider = { request: async ({ method, params: [from, json] }) => {
    assert.equal(method, 'eth_signTypedData_v4');
    assert.equal(from, s.user.address);
    const t = JSON.parse(json);
    assert.equal(t.types.EIP712Domain.length, 4);
    assert.equal(hashDomain({ domain: t.domain, types: t.types }), hashDomain({ domain: t.domain, types: { EIP712Domain: t.types.EIP712Domain } }));
    const { EIP712Domain, ...types } = t.types;
    return s.user.signTypedData({ ...t, types });
  } };
  const a = await s.client.sign({ type: 'Action', message, signer: s.user });
  const b = await s.client.sign({ type: 'Action', message, signer: { provider, address: s.user.address } });
  assert.deepEqual(a, b);
  const ledger = { provider: { request: async (x) => (await provider.request(x)).replace(/1b$/, '00').replace(/1c$/, '01') }, address: s.user.address };
  assert.deepEqual(await s.client.sign({ type: 'Action', message, signer: ledger }), a);
  assert.equal(a.intent.maxFee, (2n ** 200n).toString());
});

test('client: submit never pays unless asked, and respects limit and confirmation', async () => {
  const user = account();
  const calls = [];
  const base = { nonce: '4', maxDeadlineSec: 600, free: { maxFee: '0', limited: null }, paid: { fee: '400', redeemFee: '0', maxFee: '500', limited: null } };
  let quote = base;
  const fetch = async (url, init) => { calls.push([url, init?.body]); return { ok: true, status: 200, json: async () => (url.endsWith('/quote') ? quote : { id: '0x1' }) }; };
  const c = createRelayerClient({ url: 'http://x/', chainId: 31337, verifier: at(1), gateway: at(2), token: at(3), fetch });
  const args = { type: 'Action', fields: { user: user.address, kind: 1, ref: REF }, signer: user };
  const sent = () => calls.filter(([u]) => u.endsWith('/relay')).map(([, b]) => JSON.parse(b).intent.maxFee);

  await c.submit(args);
  await c.submit({ ...args, pay: 'paid' });
  assert.deepEqual(sent(), ['0', '500']);

  quote = { ...base, free: { maxFee: '0', limited: { scope: 'ip', retryAfter: 60 } } };
  await assert.rejects(c.submit(args), (e) => e instanceof RelayerError && e.code === 'free_limit_reached' && e.paidAvailable === true && e.retryAfter === 60 && e.quote.paid.fee === '400');
  quote = { ...base, free: null };
  await assert.rejects(c.submit(args), (e) => e.code === 'free_not_available' && e.paidAvailable === true);
  quote = { ...base, free: null, paid: null };
  await assert.rejects(c.submit({ ...args, pay: 'paid' }), { code: 'paid_not_available', paidAvailable: false });
  quote = { ...base, paid: { ...base.paid, maxFee: '0' } };
  await assert.rejects(c.submit({ ...args, pay: 'paid' }), { code: 'bad_quote' });
  quote = { ...base, pending: true };
  await assert.rejects(c.submit(args), { code: 'previous_pending' });
  quote = base;
  await assert.rejects(c.submit({ ...args, pay: 'paid', maxFee: 499n }), { code: 'fee_above_limit' });
  await assert.rejects(c.submit({ ...args, pay: 'paid', confirm: () => false }), { code: 'declined' });
  await assert.rejects(c.submit({ ...args, pay: 'auto' }), TypeError);
  assert.deepEqual(sent(), ['0', '500']);
});

test('the ABI holds the five user entry points and nothing administrative', () => {
  assert.deepEqual(gatewayAbi.filter((x) => x.type === 'function' && x.stateMutability !== 'view').map((x) => x.name).sort(),
    ['executeAction', 'executeClaim', 'executeDelegate', 'executeRedeem', 'executeTransfer']);
});
