// Extract the embedded rival genomes from src/pet/sim.js into subnet/pet/rivals.json.
// Usage (from the repo root): node subnet/tools/extract_rivals.js
const path = require('path');
const fs = require('fs');
const P = require(path.join(__dirname, '..', '..', 'src', 'pet', 'sim.js'));
const out = P._internal.RIVAL_DATA.map(d => ({ id: d.id, name: d.name, level: d.level, style: d.style, skills: d.skills, genome: d.genome }));
fs.writeFileSync(path.join(__dirname, '..', 'pet', 'rivals.json'), JSON.stringify({ version: P.VERSION, rivals: out }, null, 0) + '\n');
console.log('wrote', out.length, 'rivals from', P.VERSION);
