// node build.js  ->  dist/index.html (single self-contained file)
const fs = require('fs'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, 'src/index.html'), 'utf8');
const engine = fs.readFileSync(path.join(__dirname, 'src/engine.js'), 'utf8');
const tag = '<script src="engine.js"></script>';
if (!html.includes(tag)) throw new Error('engine script tag not found');
fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'dist/index.html'), html.replace(tag, () => '<script>\n' + engine + '</script>'));
console.log('built dist/index.html');
