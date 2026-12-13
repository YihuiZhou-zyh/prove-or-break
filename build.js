// node build.js  ->  dist/ : the game at the site root (src/pet), docs/ (explainer), deck/ (pitch deck)
const fs = require('fs'), path = require('path');
const R = (...p) => path.join(__dirname, ...p);
const copyDir = (from, to, skip = []) => {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (skip.includes(e.name) || e.name === '.DS_Store' || /^(test-|zz-)/.test(e.name)) continue; // no test or scratch files on the public site
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b, skip); else fs.copyFileSync(a, b);
  }
};

fs.rmSync(R('dist'), { recursive: true, force: true });

// 1. the game: ES modules + sim.js, copied as-is (no bundling)
copyDir(R('src/pet'), R('dist'), ['SPEC.md']);
console.log('built dist/ (game)');

// 2. docs: one self-contained page with the simulation core inlined
const inline = [['<script src="sim.js"></script>', 'src/pet/sim.js'], ['<script src="engine.js"></script>', 'archive/engine.js']];
{
  let html = fs.readFileSync(R('src/docs.html'), 'utf8');
  const hit = inline.find(([tag, file]) => html.includes(tag) && fs.existsSync(R(file)));
  if (!hit) throw new Error('src/docs.html: no known core script tag found');
  html = html.replace(hit[0], () => '<script>\n' + fs.readFileSync(R(hit[1]), 'utf8') + '</script>');
  fs.mkdirSync(R('dist/docs'), { recursive: true });
  fs.writeFileSync(R('dist/docs/index.html'), html);
  console.log('built dist/docs/index.html (inlined ' + hit[1] + ')');
}

// 3. pitch deck: a plain static page
fs.mkdirSync(R('dist/deck'), { recursive: true });
fs.copyFileSync(R('src/deck.html'), R('dist/deck/index.html'));
console.log('built dist/deck/index.html');
