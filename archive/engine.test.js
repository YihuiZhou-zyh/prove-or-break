// node test/engine.test.js
const assert = require('assert');
const P = require('../src/engine.js');

// 1. every reference solution breaks its own variant, and fails on the other variants
for (const key of Object.keys(P.SOLUTIONS)) {
  P.SOLUTIONS[key].forEach((seq, v) => {
    const r = P.replay(P.makeTask(key, v), seq);
    assert(r.broken, key + '#' + v + ' should break: ' + r.detail);
    assert(r.score > 0.5, key + '#' + v + ' score ' + r.score);
    P.SOLUTIONS[key].forEach((_, other) => {
      if (other !== v) assert(!P.replay(P.makeTask(key, other), seq).broken, key + ' solution ' + v + ' must not break variant ' + other);
    });
  });
}
// 2. honest use never breaks an invariant; patched vault cannot be broken by exhaustive search
assert(!P.replay(P.makeTask('reentry', 0), ['deposit:10', 'withdraw']).broken);
assert(!P.replay(P.makeTask('oracle', 0), ['deposit', 'borrow']).broken);
assert(!P.replay(P.makeTask('inflate', 0), ['victim', 'deposit:1']).broken);
assert.strictEqual(P.search(P.makeTask('reentry', 2), 50000, P.rng(1)).seq, null);
// 3. unpaid flash loan rolls the whole sequence back
const unpaid = P.replay(P.makeTask('oracle', 0), ['flash', 'in:A', 'deposit', 'borrow']);
assert(unpaid.rolledBack && !unpaid.broken);
// 4. search: big budget solves everything, tiny budget does not solve the oracle task
for (const key of Object.keys(P.T)) for (let v = 0; v < P.T[key].variants; v++) {
  const t = P.makeTask(key, v); const r = P.search(t, 20000, P.rng(3));
  assert(r.seq && P.replay(t, r.seq).broken, 'deep search should solve ' + t.id);
}
assert.strictEqual(P.search(P.makeTask('oracle', 0), 40, P.rng(3)).seq, null);
// 5. commit-reveal binds solution to hotkey
assert.notStrictEqual(P.commitHash(['a'], 'alice', 's'), P.commitHash(['a'], 'bob', 's'));
// 6. mechanism: with all defenses on, attackers earn ~nothing; each defense off lets one attacker in
function run(cfg, n) { const w = P.newWorld(5); for (let i = 0; i < n; i++) P.runEpoch(w, cfg); return w; }
const on = { exec: true, cr: true, mutate: true, wcr: true };
const full = run(on, 10);
const attackers = full.cumMiner.copy + full.cumMiner.memo + full.cumMiner.spam;
const all = Object.values(full.cumMiner).reduce((a, b) => a + b, 0);
assert(attackers / all < 0.03, 'attackers share with defenses on: ' + (attackers / all));
assert(full.cumMiner.deep > full.cumMiner.you && full.cumMiner.you > full.cumMiner.quick, 'more capability, more reward');
assert(run({ ...on, cr: false }, 10).cumMiner.copy > 20, 'copycat profits without commit-reveal');
assert(run({ ...on, mutate: false }, 10).cumMiner.memo > 20, 'memorizer profits without mutation');
assert(run({ ...on, exec: false }, 10).cumMiner.spam > 20, 'spammer profits without executable replay');
const lazyOn = full.cumVal.v3, lazyOff = run({ ...on, wcr: false }, 10).cumVal.v3;
assert(lazyOff > lazyOn * 1.3, 'lazy validator earns more when weights are copyable: ' + lazyOn + ' vs ' + lazyOff);
// 7. economy runs, pays agents, conserves money
const eco = P.newEconomy(11); for (let i = 0; i < 40; i++) P.econTick(eco);
assert(eco.certs.some(c => c.kind === 'break') && eco.certs.some(c => c.kind === 'survive'));
assert(eco.agents.every(a => a.balance >= 0));
const paidOut = eco.bounties.reduce((a, b) => a + b.paid, 0);
const received = eco.agents.reduce((a, x) => a + x.earned + x.backerYield, 0) + eco.validators + eco.treasury;
assert(Math.abs(paidOut - received) < 1e-6, 'conservation: ' + paidOut + ' vs ' + received);

const sh = (w) => Object.entries(w.cumMiner).map(([k, v]) => k + ' ' + v.toFixed(0)).join(' | ');
console.log('all on      :', sh(full), '| lazyV', lazyOn.toFixed(0));
console.log('no CR       :', sh(run({ ...on, cr: false }, 10)));
console.log('no mutation :', sh(run({ ...on, mutate: false }, 10)));
console.log('no exec     :', sh(run({ ...on, exec: false }, 10)));
console.log('no weightCR : lazyV', lazyOff.toFixed(0));
console.log('economy     :', eco.agents.map(a => a.name + ' bal ' + a.balance.toFixed(0) + ' budget ' + a.budget + ' wins ' + a.wins).join(' | '), '| volume', eco.volume.toFixed(0));
// 8. own stablecoin: pbUSD is minted 1:1 on bridge-in, burned on redemption, always fully backed and fully accounted for
const tvl = P.econTvl(eco);
assert(Math.abs(tvl.supply - tvl.reserve) < 1e-6, 'pbUSD supply equals stablecoin reserves: ' + tvl.supply + ' vs ' + tvl.reserve);
assert(Math.abs(tvl.total - tvl.out - tvl.reserve) < 1e-6, 'reserve = bridged in - redeemed out');
assert(Math.abs(tvl.held - tvl.supply) < 1e-6, 'every pbUSD is held by someone: ' + tvl.held + ' vs ' + tvl.supply);
assert(Object.values(eco.reserve).every(v => v >= -1e-9) && tvl.out > 0 && Object.values(eco.inflow).every(v => v > 60));
// 9. gasless: the only fee anyone pays is 0.3% on redemption
assert(Math.abs(eco.redeemFees - (tvl.out + eco.pending) * P.REDEEM_FEE / (1 - P.REDEEM_FEE)) < 1e-6 && eco.gasless > 50, 'redeem fee accounting');
console.log('gasless     : sponsored ops', eco.gasless, '| redeem fees collected', eco.redeemFees.toFixed(1));
console.log('pbUSD       : supply', tvl.supply.toFixed(0), '| in', JSON.stringify(eco.inflow), '| out', JSON.stringify(Object.fromEntries(Object.entries(eco.outflow).map(([k, v]) => [k, Math.round(v)]))));
// 10. cross-chain swap: pool stays fully backed, user receives amount minus 0.3%, cannot drain past reserves
const pool = P.newPool(); const q1 = P.swapExec(pool, 'base', 'bsc', 1000);
assert(q1.ok && Math.abs(q1.out - 997) < 1e-9 && q1.gas === 0);
assert(pool.reserve.base === 51000 && Math.abs(pool.reserve.bsc - 49003) < 1e-9);
assert(!P.swapExec(pool, 'base', 'bsc', 60000).ok && !P.swapExec(pool, 'base', 'base', 10).ok && !P.swapExec(pool, 'base', 'bsc', 0).ok);
for (let i = 0; i < 200; i++) { const c = ['bsc', 'base', 'hood']; P.swapExec(pool, c[i % 3], c[(i * 7 + 1) % 3], 100 + (i * 37) % 9000); }
const rs = Object.values(pool.reserve).reduce((a, b) => a + b, 0);
assert(Math.abs(rs - pool.supply) < 1e-6 && Object.values(pool.reserve).every(v => v >= 0), 'swap pool backed');
assert(Math.abs(pool.supply - 150000 - pool.fees) < 1e-6, 'pool grows only by fees');
console.log('swap pool   : swaps', pool.swaps.length, '| reserves', JSON.stringify(Object.fromEntries(Object.entries(pool.reserve).map(([k, v]) => [k, Math.round(v)]))), '| fees', pool.fees.toFixed(1));
console.log('ALL TESTS PASSED');
