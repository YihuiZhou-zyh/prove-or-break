// Reads a JSON job list from stdin, runs it through the reference JS engine, prints JSON results.
// job: {op:'replay', key, variant, seq} | {op:'search', key, variant, budget, seed} | {op:'hash', str} | {op:'rng', seed, n}
const P = require('../../src/engine.js');
let buf = '';
process.stdin.on('data', (d) => { buf += d; });
process.stdin.on('end', () => {
  const jobs = JSON.parse(buf);
  const out = jobs.map((j) => {
    if (j.op === 'replay') {
      const r = P.replay(P.makeTask(j.key, j.variant), j.seq);
      return { broken: r.broken, severity: r.severity, score: r.score, detail: r.detail, rolledBack: !!r.rolledBack,
        trace: r.trace.map((t) => [t.a, t.ok, t.note]) };
    }
    if (j.op === 'search') { const r = P.search(P.makeTask(j.key, j.variant), j.budget, P.rng(j.seed)); return { seq: r.seq, score: r.score, nodes: r.nodes }; }
    if (j.op === 'hash') return P.hash(j.str);
    if (j.op === 'rng') { const r = P.rng(j.seed); return Array.from({ length: j.n }, () => r()); }
    throw new Error('bad op ' + j.op);
  });
  process.stdout.write(JSON.stringify(out));
});
