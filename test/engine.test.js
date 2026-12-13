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
// 8. capital flows INTO the subnet: every bridged-in USDC stays on Bittensor (escrow, payouts, credits, agent vaults)
const tvl = P.econTvl(eco); const posted = eco.bounties.reduce((a, b) => a + b.amount, 0);
assert(Math.abs(tvl.total - (posted + tvl.vaults)) < 1e-6, 'inflow = bounties + backer deposits');
assert(Math.abs(posted - (tvl.locked + paidOut + eco.credits)) < 1e-6, 'bounty money is locked, paid out on the subnet, or kept as subnet credit');
assert(tvl.vaults > 0 && Object.values(eco.inflow).every(v => v > 0));
console.log('inflow      :', JSON.stringify(eco.inflow), '| agent vaults', tvl.vaults, '| credits', eco.credits.toFixed(0));
console.log('ALL TESTS PASSED');
