// node build.js  ->  dist/ : index.html (redirect into the game), arena/ (the game), docs/ (explainer), deck/ (pitch deck)
const fs = require('fs'), path = require('path');
const engine = fs.readFileSync(path.join(__dirname, 'src/engine.js'), 'utf8');
const tag = '<script src="engine.js"></script>';
fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });
fs.copyFileSync(path.join(__dirname, 'src/index.html'), path.join(__dirname, 'dist/index.html')); // home: sends visitors straight into the one game
for (const [src, out] of [['src/docs.html', 'dist/docs/index.html']]) {
  const html = fs.readFileSync(path.join(__dirname, src), 'utf8');
  if (!html.includes(tag)) throw new Error('engine script tag not found in ' + src);
  fs.mkdirSync(path.dirname(path.join(__dirname, out)), { recursive: true });
  fs.writeFileSync(path.join(__dirname, out), html.replace(tag, () => '<script>\n' + engine + '</script>'));
  console.log('built ' + out);
}

// demo deck: a plain static page
if (fs.existsSync(path.join(__dirname, 'src/deck.html'))) { fs.mkdirSync(path.join(__dirname, 'dist/deck'), { recursive: true }); fs.copyFileSync(path.join(__dirname, 'src/deck.html'), path.join(__dirname, 'dist/deck/index.html')); console.log('built dist/deck/index.html'); }
// 3D arena game: copy as-is (ES modules, served over http) plus the engine
const copyDir = (from, to) => { fs.mkdirSync(to, { recursive: true }); for (const e of fs.readdirSync(from, { withFileTypes: true })) { const a = path.join(from, e.name), b = path.join(to, e.name); if (e.isDirectory()) copyDir(a, b); else fs.copyFileSync(a, b); } };
if (fs.existsSync(path.join(__dirname, 'src/arena/index.html'))) {
  copyDir(path.join(__dirname, 'src/arena'), path.join(__dirname, 'dist/arena'));
  fs.copyFileSync(path.join(__dirname, 'src/engine.js'), path.join(__dirname, 'dist/arena/engine.js'));
  console.log('built dist/arena/');
}
