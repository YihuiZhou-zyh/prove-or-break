// node build.js  ->  dist/index.html (game) and dist/docs/index.html (docs + mechanism demo), each one self-contained file
const fs = require('fs'), path = require('path');
const engine = fs.readFileSync(path.join(__dirname, 'src/engine.js'), 'utf8');
const tag = '<script src="engine.js"></script>';
for (const [src, out] of [['src/index.html', 'dist/index.html'], ['src/docs.html', 'dist/docs/index.html']]) {
  const html = fs.readFileSync(path.join(__dirname, src), 'utf8');
  if (!html.includes(tag)) throw new Error('engine script tag not found in ' + src);
  fs.mkdirSync(path.dirname(path.join(__dirname, out)), { recursive: true });
  fs.writeFileSync(path.join(__dirname, out), html.replace(tag, () => '<script>\n' + engine + '</script>'));
  console.log('built ' + out);
}
