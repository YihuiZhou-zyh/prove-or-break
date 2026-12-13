// node test/sim.test.js   (plain Node, no framework; exits non-zero on failure)
// Set PETSIM_QUICK=1 to run a reduced learning study (fewer seeds) while iterating.
'use strict';
const fs = require('fs');
const path = require('path');
const P = require('../src/pet/sim.js');

let failures = 0;
function check(cond, msg) {
  if (cond) console.log('  ok   ' + msg);
  else { failures++; console.log('  FAIL ' + msg); }
}
function section(t) { console.log('\n== ' + t); }
const now = () => Number(process.hrtime.bigint()) / 1e6;
const T0 = now();
const SK = ['dash', 'brace', 'feint'];
const net = (g, skills) => ({ kind: 'net', genome: g, skills: skills || SK });
const bot = id => ({ kind: 'bot', id });
const QUICK = !!process.env.PETSIM_QUICK;

console.log('PetSim ' + P.VERSION + '  GENOME_LEN=' + P.GENOME_LEN + '  BOTS=' + P.BOTS.length + '  rivals=' + P.rivals.length);

// ------------------------------------------------------------------ 0. API surface
section('0. API surface');
for (const k of ['VERSION', 'TICK_HZ', 'MAX_TICKS', 'RING_R', 'PET_R', 'rng', 'hash', 'SKILLS', 'STYLES', 'BOTS', 'GENOME_LEN',
  'newGenome', 'genomeHash', 'newMatch', 'step', 'runMatch', 'verify', 'newTrainer', 'trainStep', 'level', 'rivals']) {
  check(P[k] !== undefined, 'PetSim.' + k + ' exists');
}
check(P.TICK_HZ === 30 && P.MAX_TICKS === 900, 'TICK_HZ 30, MAX_TICKS 900');
check(P.BOTS.length >= 6 && P.BOTS.every((b, i) => b.level === i + 1 && b.id && b.name), 'BOTS levels 1..N (N>=6) with id/name');
check(P.SKILLS.map(s => s.id).join() === 'dash,brace,feint' && P.STYLES.map(s => s.id).join() === 'brave,steady,tricky', 'SKILLS / STYLES ids');
check(P.newGenome(1).length === P.GENOME_LEN && P.newGenome(1).every(Number.isFinite), 'newGenome length and finite');
check(/^[0-9a-f]{8}$/.test(P.hash('abc')) && P.hash('abc') === '1a47e90b', 'FNV-1a hash("abc") = 1a47e90b');
{
  const st = P.newMatch(net(P.newGenome(3)), bot('keeper'), 5);
  P.step(st);
  const p = st.pets[0];
  check(['x', 'y', 'vx', 'vy', 'stamina', 'act', 'actT', 'out'].every(k => k in p) && 'x' in p.facing, 'pet fields');
  check(st.think[0] && st.think[0].inputs.length && st.think[0].outputs.length === 5 && 'x' in st.think[0].want &&
    ['chase', 'push', 'dodge', 'recover', 'center'].includes(st.think[0].mood), 'think[0] for net');
  check(st.think[1] === null, 'think[1] null for bot');
  check(Array.isArray(st.events) && st.t === 1 && st.done === false, 'events / t / done');
}

// ------------------------------------------------------------------ 1. determinism
section('1. Determinism');
{
  const A = net(P.newGenome(11)), B = net(P.newGenome(12));
  const pairs = [[A, B], [A, bot('fox')], [bot('dasher'), bot('bracer')], [bot('sleepy'), net(P.newGenome(5), ['dash'])]];
  let okRepeat = true, okManual = true;
  for (const [a, b] of pairs) for (let s = 0; s < 10; s++) {
    const r1 = P.runMatch(a, b, s), r2 = P.runMatch(a, b, s);
    if (r1.digest !== r2.digest || r1.winner !== r2.winner || r1.ticks !== r2.ticks) okRepeat = false;
    const st = P.newMatch(a, b, s);
    while (!st.done) P.step(st);
    if (P.digest(st) !== r1.digest || st.winner !== r1.winner || st.t !== r1.ticks) okManual = false;
  }
  check(okRepeat, 'same (A,B,seed) -> identical digest on repeated runs');
  check(okManual, 'manual stepping == runMatch (digest, winner, ticks)');
  const ds = new Set(); for (let s = 0; s < 20; s++) ds.add(P.runMatch(A, B, s).digest);
  check(ds.size >= 18, 'different seeds give different matches (' + ds.size + '/20 distinct digests)');
}

// ------------------------------------------------------------------ 2. verify
section('2. verify');
{
  const a = net(P.newGenome(21)), b = bot('keeper'), seed = 777;
  const r = P.runMatch(a, b, seed);
  const rec = { a, b, seed, winner: r.winner, ticks: r.ticks, digest: r.digest };
  check(P.verify(rec) === true, 'accepts a true record');
  check(P.verify(Object.assign({}, rec, { winner: 1 - r.winner })) === false, 'rejects flipped winner');
  check(P.verify(Object.assign({}, rec, { digest: r.digest === '00000000' ? '00000001' : '00000000' })) === false, 'rejects changed digest');
  check(P.verify(Object.assign({}, rec, { seed: seed + 1 })) === false, 'rejects different seed');
  check(P.verify(Object.assign({}, rec, { ticks: r.ticks + 1 })) === false, 'rejects changed ticks');
  const g2 = a.genome.slice(); g2[0] += 0.5;
  check(P.verify(Object.assign({}, rec, { a: net(g2) })) === false, 'rejects a different brain');
}

// ------------------------------------------------------------------ 3. symmetry / fairness
section('3. Symmetry / fairness');
{
  const trainedForFair = (() => { const tr = P.newTrainer(P.newGenome(4), { style: 'brave', skills: SK, seed: 4 }); for (let i = 0; i < 30; i++) P.trainStep(tr); return tr.genome; })();
  const kinds = [['newborn net', net(P.newGenome(8))], ['trained net', net(trainedForFair)], ['keeper bot', bot('keeper')], ['fox bot', bot('fox')]];
  let all0 = 0, allN = 0;
  for (const [name, f] of kinds) {
    let w0 = 0; const n = 600;
    for (let s = 0; s < n; s++) if (P.runMatch(f, f, 100000 + s).winner === 0) w0++;
    all0 += w0; allN += n;
    const pct = 100 * w0 / n;
    check(pct >= 45 && pct <= 55, 'identical ' + name + ': slot 0 wins ' + pct.toFixed(1) + '% / slot 1 ' + (100 - pct).toFixed(1) + '% over ' + n + ' seeds');
  }
  console.log('     overall slot-0 win rate ' + (100 * all0 / allN).toFixed(1) + '%');
  // exact mirror: swapping A and B with the point-reflected start flips the winner, same ticks
  let flips = 0, total = 0;
  const X = net(trainedForFair), Y = net(P.newGenome(9));
  for (const [a, b] of [[X, Y], [X, bot('fox')], [bot('dasher'), bot('bracer')], [bot('sleepy'), Y]]) for (let s = 0; s < 50; s++) {
    const r = P.runMatch(a, b, s), m = P.runMatch(b, a, s, { mirror: true });
    total++; if (m.winner === 1 - r.winner && m.ticks === r.ticks) flips++;
  }
  check(flips === total, 'swap A/B with mirrored start flips the winner (' + flips + '/' + total + ')');
}

// ------------------------------------------------------------------ 4. bot ladder
section('4. Bot ladder (row win % vs column, 100 seeds, alternating slots)');
{
  const B = P.BOTS, n = 100, M = [];
  for (let i = 0; i < B.length; i++) {
    M[i] = [];
    for (let j = 0; j < B.length; j++) {
      let w = 0;
      for (let s = 0; s < n; s++) {
        if (s & 1) { if (P.runMatch(bot(B[j].id), bot(B[i].id), 2000 + s).winner === 1) w++; }
        else if (P.runMatch(bot(B[i].id), bot(B[j].id), 2000 + s).winner === 0) w++;
      }
      M[i][j] = w;
    }
  }
  console.log('     ' + ''.padEnd(16) + B.map(b => ('L' + b.level).padStart(5)).join(''));
  for (let i = 0; i < B.length; i++) console.log('     ' + ('L' + B[i].level + ' ' + B[i].name).padEnd(16 - B[i].name.length) + M[i].map(x => String(x).padStart(5)).join(''));
  for (let i = 1; i < B.length; i++) check(M[i][i - 1] >= 60, B[i].name + ' (L' + B[i].level + ') beats ' + B[i - 1].name + ' ' + M[i][i - 1] + '%');
}

// ------------------------------------------------------------------ 5. learning
section('5. LEARNING: generations until the pet first reaches level k (from newGenome)');
const trained = { brave: [], steady: [], tricky: [] };
{
  const seeds = QUICK ? [1, 2] : [1, 2, 3, 4, 5];
  const GENS = QUICK ? 120 : 300;
  const N = P.BOTS.length;
  const t0 = now(); let steps = 0;
  console.log('     style   seed  L0  ' + Array.from({ length: N }, (_, k) => ('L' + (k + 1)).padStart(5)).join('') + '   final');
  let ok1 = true, ok3 = true;
  for (const style of ['brave', 'steady', 'tricky']) for (const seed of seeds) {
    const tr = P.newTrainer(P.newGenome(seed), { style, skills: SK, seed });
    const first = new Array(N + 1).fill(null);
    for (let k = 0; k <= tr.level; k++) first[k] = 0;
    for (let g = 0; g < GENS; g++) {
      const r = P.trainStep(tr); steps++;
      for (let k = 0; k <= r.level; k++) if (first[k] === null) first[k] = r.gen;
    }
    const startLv = P.level(net(P.newGenome(seed)));
    if (first[1] === null || first[1] > 40) ok1 = false;
    if (first[3] === null || first[3] > 300) ok3 = false;
    trained[style].push(tr.genome.slice());
    console.log('     ' + style.padEnd(7) + String(seed).padStart(5) + String(startLv).padStart(4) + '  ' +
      first.slice(1).map(x => (x === null ? '-' : String(x)).padStart(5)).join('') + '   L' + tr.level);
  }
  const ms = now() - t0;
  console.log('     (' + steps + ' trainSteps, ' + (ms / 1000).toFixed(1) + ' s wall, ' + (ms / steps).toFixed(1) + ' ms/step)');
  check(ok1, 'every run reaches level 1 within 40 generations');
  check(ok3, 'every run reaches level 3 within 300 generations');
  // determinism of training
  const t1 = P.newTrainer(P.newGenome(7), { style: 'tricky', skills: SK, seed: 3 });
  const t2 = P.newTrainer(P.newGenome(7), { style: 'tricky', skills: SK, seed: 3 });
  for (let i = 0; i < 10; i++) { P.trainStep(t1); P.trainStep(t2); }
  check(P.genomeHash(t1.genome) === P.genomeHash(t2.genome) && t1.gen === 10, 'training is deterministic given the trainer seed');
  // skills restriction is respected
  const tr = P.newTrainer(P.newGenome(2), { style: 'brave', skills: ['dash'], seed: 2 });
  for (let i = 0; i < 20; i++) P.trainStep(tr);
  let illegal = 0;
  for (let s = 0; s < 10; s++) {
    const st = P._internal.playHeadless(net(tr.genome, ['dash']), bot('keeper'), s);
    illegal += st.stats[0].brace + st.stats[0].feint;
  }
  check(illegal === 0, 'a fighter only uses skills in its skills list');
}

// ------------------------------------------------------------------ 6. styles differ
section('6. Styles differ measurably');
{
  const res = {};
  for (const style of ['brave', 'steady', 'tricky']) {
    let winT = 0, wins = 0, sumR = 0, n = 0, feints = 0, matches = 0, tan = 0;
    for (const g of trained[style]) {
      for (let k = 0; k < P.BOTS.length; k++) for (let s = 0; s < 10; s++) {
        const me = s & 1;
        const st = me ? P._internal.playHeadless(bot(P.BOTS[k].id), net(g), 3000 + s) : P._internal.playHeadless(net(g), bot(P.BOTS[k].id), 3000 + s);
        const S = st.stats[me];
        if (st.winner === me) { wins++; winT += st.t; }
        sumR += S.sumR; n += S.n; feints += S.feint; tan += S.sumTan; matches++;
      }
    }
    res[style] = { winSec: winT / Math.max(1, wins) / 30, avgR: sumR / n, feints: feints / matches, tan: tan / n, winPct: 100 * wins / matches };
    console.log('     ' + style.padEnd(7) + ' avg win time ' + res[style].winSec.toFixed(2) + ' s   avg dist from centre ' + res[style].avgR.toFixed(2) +
      '   feints/match ' + res[style].feints.toFixed(2) + '   sideways speed ' + res[style].tan.toFixed(2) + '   win% ' + res[style].winPct.toFixed(0));
  }
  check(res.brave.winSec < res.steady.winSec && res.brave.winSec < res.tricky.winSec, 'brave wins fastest');
  check(res.steady.avgR < res.brave.avgR && res.steady.avgR < res.tricky.avgR, 'steady stays closest to the centre');
  check(res.tricky.feints > res.brave.feints && res.tricky.feints > res.steady.feints, 'tricky feints most');
}


// ------------------------------------------------------------------ 6b. free-text prompt -> goals
section('6b. Free-text prompt (parsePrompt + goals-driven training)');
function behaviour(g, skills, nb) {
  let winT = 0, wins = 0, sumR = 0, n = 0, dash = 0, feint = 0, m = 0;
  for (let k = 0; k < nb; k++) for (let s = 0; s < 10; s++) {
    const me = s & 1, f = net(g, skills), b = bot(P.BOTS[k].id);
    const st = me ? P._internal.playHeadless(b, f, 3000 + s) : P._internal.playHeadless(f, b, 3000 + s);
    const S = st.stats[me];
    if (st.winner === me) { wins++; winT += st.t; }
    sumR += S.sumR; n += S.n; dash += S.dash; feint += S.feint; m++;
  }
  return { winSec: winT / Math.max(1, wins) / 30, avgR: sumR / n, dash: dash / m, feint: feint / m, winPct: 100 * wins / m };
}
{
  const g = t => P.parsePrompt(t).goals;
  const show = t => { const r = P.parsePrompt(t); console.log('     "' + t + '" -> ' + JSON.stringify(r.goals) + '  [' + r.understood.map(u => u.words + ': ' + u.effect).join('; ') + ']'); return r; };
  let r = show('多用冲撞，别靠近边缘'); check(r.goals.dash > 0 && r.goals.caution > 0, 'dash up, caution up');
  r = show('稳一点，守住中间'); check(r.goals.center > 0 && r.goals.aggression < 0, 'center up, aggression down');
  r = show('灵活点，多绕到背后'); check(r.goals.evasion > 0 && r.goals.feint > 0, 'evasion and feint up');
  r = show('猛冲！速战速决'); check(r.goals.aggression > 0 && r.goals.dash > 0, 'aggression and dash up');
  r = show('不要用闪身'); check(r.goals.feint <= -0.9, 'feint strongly down');
  r = show('衝！別靠近邊緣'); check(r.goals.dash > 0 && r.goals.caution > 0, 'Traditional Chinese works');
  r = show('小心啲，唔好冒险'); check(r.goals.caution > 0 && r.goals.aggression < 0, 'Cantonese-style wording works');
  r = show("Be careful, don't dash, stay in the middle"); check(r.goals.caution > 0 && r.goals.dash < 0 && r.goals.center > 0, 'English keywords and negation');
  r = show('今天天气不错'); check(r.unknown === true && r.understood.length === 0, 'unknown when nothing matched');
  check(r.understood !== undefined && P.parsePrompt('').unknown === true, 'empty prompt is unknown');
  check(Array.isArray(P.PROMPT_EXAMPLES) && P.PROMPT_EXAMPLES.length >= 6 && P.PROMPT_EXAMPLES.every(t => !P.parsePrompt(t).unknown), 'PROMPT_EXAMPLES (' + P.PROMPT_EXAMPLES.length + ') all understood');
  const dist = (a, b) => P.GOAL_KEYS.reduce((s, k) => s + (a[k] - b[k]) * (a[k] - b[k]), 0);
  check(P.STYLES.every(st => { const pg = g(st.prompt); return P.STYLES.every(o => dist(pg, st.goals) <= dist(pg, o.goals)) && dist(pg, st.goals) < 0.05; }), 'each preset prompt parses to its own preset goals');
  // opposite prompts, same newborns, same generations
  const A = '猛冲，速战速决', B = '稳住，守中间，别冒险，少冲撞';
  const seeds = QUICK ? [1, 2] : [1, 2, 3, 4];
  const agg = { winSec: 0, avgR: 0, dash: 0 }, cau = { winSec: 0, avgR: 0, dash: 0 };
  for (const sd of seeds) {
    for (const [txt, acc] of [[A, agg], [B, cau]]) {
      const tr = P.newTrainer(P.newGenome(sd), { goals: g(txt), skills: SK, seed: sd });
      for (let i = 0; i < 150; i++) P.trainStep(tr);
      const b = behaviour(tr.genome, SK, P.BOTS.length);
      acc.winSec += b.winSec / seeds.length; acc.avgR += b.avgR / seeds.length; acc.dash += b.dash / seeds.length;
    }
  }
  console.log('     "' + A + '": win time ' + agg.winSec.toFixed(2) + ' s, dist from centre ' + agg.avgR.toFixed(2) + ', dashes/match ' + agg.dash.toFixed(2));
  console.log('     "' + B + '": win time ' + cau.winSec.toFixed(2) + ' s, dist from centre ' + cau.avgR.toFixed(2) + ', dashes/match ' + cau.dash.toFixed(2));
  check(agg.winSec < cau.winSec, 'aggressive prompt wins faster');
  check(cau.avgR < agg.avgR, 'cautious prompt stays nearer the centre');
  check(agg.dash > cau.dash, 'aggressive prompt dashes more');
  // "don't use X"
  let fe = 0;
  for (const sd of seeds) {
    const tr = P.newTrainer(P.newGenome(sd), { goals: g('不要用闪身'), skills: SK, seed: sd });
    for (let i = 0; i < 100; i++) P.trainStep(tr);
    fe += behaviour(tr.genome, SK, 8).feint / seeds.length;
  }
  console.log('     "不要用闪身": feints per match after 100 generations ' + fe.toFixed(3));
  check(fe < 0.1, '"不要用闪身" drives feint usage to ~0');
}

// ------------------------------------------------------------------ 7. human tape
section('7. Human tape');
let tapeRecord = null;
{
  const opp = bot('keeper'), seed = 4242;
  const st = P.newMatch({ kind: 'human' }, opp, seed);
  const r = P.rng(99);
  while (!st.done) {
    const t = st.t, me = st.pets[0], op = st.pets[1];
    let ax = op.x - me.x, ay = op.y - me.y; const l = Math.sqrt(ax * ax + ay * ay) || 1;
    ax = ax / l * 0.9 + (r() - 0.5) * 0.3; ay = ay / l * 0.9 + (r() - 0.5) * 0.3;
    const btn = (t % 50 === 20) ? 1 : (t % 70 === 35 ? 2 : (t % 90 === 60 ? 4 : 0));
    P.step(st, { ax, ay, btn });
  }
  check(st.tape.length === st.t, 'state.tape has one entry per tick (' + st.tape.length + ')');
  const tape = { kind: 'tape', inputs: JSON.parse(JSON.stringify(st.tape)) };
  const rr = P.runMatch(tape, opp, seed);
  check(rr.digest === P.digest(st) && rr.winner === st.winner && rr.ticks === st.t, 'tape replay reproduces the digest (' + rr.digest + ')');
  check(P.verify({ a: tape, b: opp, seed, winner: rr.winner, ticks: rr.ticks, digest: rr.digest }), 'verify accepts the tape record');
  tapeRecord = { a: tape, b: opp, seed, winner: rr.winner, ticks: rr.ticks, digest: rr.digest };
}

// ------------------------------------------------------------------ 8. rivals
section('8. Rivals (round robin, 40 games per pair, alternating slots)');
{
  const R = P.rivals;
  check(R.length >= P.BOTS.length, 'one rival per level (' + R.length + ')');
  let ok = true;
  for (let k = 0; k < R.length; k++) {
    const lv = P.level(R[k].fighter);
    const okk = R[k].level === k + 1 && lv >= R[k].level;
    if (!okk) ok = false;
    console.log('     rival ' + (k + 1) + ' ' + R[k].name + ' (' + R[k].style + ', skills ' + R[k].fighter.skills.join('+') + ')  declared level ' + R[k].level + '  measured level ' + lv);
  }
  check(ok, 'rival k has level k and level(rival) >= k');
  const n = 40, tot = new Array(R.length).fill(0), M = [];
  for (let i = 0; i < R.length; i++) {
    M[i] = [];
    for (let j = 0; j < R.length; j++) {
      if (i === j) { M[i][j] = '-'; continue; }
      let w = 0;
      for (let s = 0; s < n; s++) {
        if (s & 1) { if (P.runMatch(R[j].fighter, R[i].fighter, 7000 + s).winner === 1) w++; }
        else if (P.runMatch(R[i].fighter, R[j].fighter, 7000 + s).winner === 0) w++;
      }
      M[i][j] = w; tot[i] += w;
    }
  }
  for (let i = 0; i < R.length; i++) console.log('     ' + ('R' + (i + 1)).padEnd(4) + M[i].map(x => String(x).padStart(4)).join('') + '   total ' + tot[i]);
  let inc = true; for (let i = 1; i < R.length; i++) if (!(tot[i] > tot[i - 1])) inc = false;
  check(inc, 'round-robin totals strictly increase with level');
}

// ------------------------------------------------------------------ 9. performance
section('9. Performance (CPU time of this process, so other load on the machine does not distort it)');
{
  const cpu = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };
  const g = trained.brave[0] || P.newGenome(1), h = trained.tricky[0] || P.newGenome(2);
  let n = 0, ticks = 0; const t0 = cpu(), w0 = now();
  while (cpu() - t0 < 1500) { const r = P.runMatch(net(g), net(h), n); ticks += r.ticks; n++; }
  const mps = n / ((cpu() - t0) / 1000);
  console.log('     net vs net (trained): ' + mps.toFixed(0) + ' matches/s CPU, ' + (n / ((now() - w0) / 1000)).toFixed(0) + ' wall (avg ' + (ticks / n / 30).toFixed(1) + ' s of game time per match)');
  check(mps >= 300, 'runMatch net vs net >= 300 matches/s');
  let n2 = 0; const t1 = cpu();
  while (cpu() - t1 < 1000) { const r = P.runMatch(net(P.newGenome(n2)), net(P.newGenome(n2 + 1)), n2); n2++; }
  console.log('     newborn vs newborn: ' + (n2 / ((cpu() - t1) / 1000)).toFixed(0) + ' matches/s CPU');
  const tr = P.newTrainer(P.newGenome(5), { style: 'steady', skills: SK, seed: 5 });
  let worst = 0, sum = 0; const G = 60;
  for (let i = 0; i < G; i++) { const a = cpu(); P.trainStep(tr); const d = cpu() - a; sum += d; if (d > worst) worst = d; }
  console.log('     trainStep: avg ' + (sum / G).toFixed(1) + ' ms CPU, worst ' + worst.toFixed(1) + ' ms (level ' + tr.level + ')');
  check(sum / G <= 40, 'trainStep average <= 40 ms');
}

// ------------------------------------------------------------------ 10. fixtures for the Python port
section('10. Fixtures');
{
  const recs = [];
  const add = (a, b, seed, note) => { const r = P.runMatch(a, b, seed); recs.push({ note, a, b, seed, winner: r.winner, ticks: r.ticks, digest: r.digest }); };
  for (let i = 0; i < 12; i++) add(net(P.newGenome(100 + i)), net(P.newGenome(200 + i), i % 2 ? ['dash'] : SK), 10 + i, 'net-vs-net random');
  const tg = [].concat(trained.brave, trained.steady, trained.tricky);
  for (let i = 0; i < 12 && tg.length; i++) add(net(tg[i % tg.length]), net(tg[(i + 3) % tg.length]), 30 + i, 'net-vs-net trained');
  for (let i = 0; i < 12; i++) add(bot(P.BOTS[i % P.BOTS.length].id), bot(P.BOTS[(i + 1) % P.BOTS.length].id), 50 + i, 'bot-vs-bot');
  for (let i = 0; i < 12; i++) add(i % 2 ? bot(P.BOTS[i % P.BOTS.length].id) : net(tg.length ? tg[i % tg.length] : P.newGenome(i)),
    i % 2 ? net(tg.length ? tg[i % tg.length] : P.newGenome(i)) : bot(P.BOTS[i % P.BOTS.length].id), 70 + i, 'net-vs-bot');
  for (let i = 0; i < 6 && i < P.rivals.length; i++) add(P.rivals[i].fighter, P.rivals[P.rivals.length - 1 - i].fighter, 90 + i, 'rival-vs-rival');
  for (let i = 0; i < 3; i++) { const r = P.runMatch(bot('fox'), net(P.newGenome(300 + i)), 95 + i, { mirror: true }); recs.push({ note: 'mirror start', mirror: true, a: bot('fox'), b: net(P.newGenome(300 + i)), seed: 95 + i, winner: r.winner, ticks: r.ticks, digest: r.digest }); }
  recs.push(Object.assign({ note: 'human tape replay' }, tapeRecord));
  const genomes = [1, 2, 3, 42].map(s => ({ seed: s, scaled1e6: P.newGenome(s).map(w => Math.floor(w * 1e6)), hash: P.genomeHash(P.newGenome(s)) }));
  const rngs = [0, 1, 42, 123456789, 4294967295].map(s => { const r = P.rng(s); const v = []; for (let i = 0; i < 8; i++) v.push(Math.floor(r() * 4294967296)); return { seed: s, firstTimes2pow32: v }; });
  const hashes = ['', 'a', 'abc', 'pet arena'].map(s => ({ str: s, hash: P.hash(s) }));
  let allOk = recs.every(r => P.verify(r));
  check(allOk, recs.length + ' fixture records all verify');
  const out = {
    version: P.VERSION,
    note: 'Generated by test/sim.test.js. digest = FNV-1a over "winner|ticks|fx(x0)|fx(y0)|fx(vx0)|fx(vy0)|fx(x1)|fx(y1)|fx(vx1)|fx(vy1)" with fx(v)=floor(v*1e6). Genomes are full doubles (JSON round-trips exactly).',
    matches: recs, newGenome: genomes, rng: rngs, hash: hashes
  };
  fs.writeFileSync(path.join(__dirname, 'sim.fixtures.json'), JSON.stringify(out));
  console.log('     wrote test/sim.fixtures.json (' + recs.length + ' matches)');
}

console.log('\nTotal wall time ' + ((now() - T0) / 1000).toFixed(1) + ' s');
if (failures) { console.log(failures + ' FAILED'); process.exit(1); }
console.log('ALL PASSED');
