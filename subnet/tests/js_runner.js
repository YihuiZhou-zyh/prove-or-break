// Bridge for the Python cross-check: reads a JSON job file, runs it on src/pet/sim.js, prints JSON results.
// Usage: node js_runner.js JOB.json
const path = require('path');
const fs = require('fs');
const P = require(path.join(__dirname, '..', '..', 'src', 'pet', 'sim.js'));
const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const out = { version: P.VERSION, matches: [], genomes: [], hashes: [], rng: [] };
for (const m of job.matches || []) out.matches.push(P.runMatch(m.a, m.b, m.seed, m.mirror ? { mirror: true } : undefined));
for (const s of job.genomeSeeds || []) { const g = P.newGenome(s); out.genomes.push({ g: g, h: P.genomeHash(g) }); }
for (const g of job.hashGenomes || []) out.hashes.push(P.genomeHash(g));
for (const s of job.rngSeeds || []) { const r = P.rng(s), v = []; for (let i = 0; i < 16; i++) v.push(r()); out.rng.push(v); }
process.stdout.write(JSON.stringify(out));
