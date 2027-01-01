// Bundles the page into dist/.
//   node scripts/build.mjs            ships public/addresses.945.json (if present)
//   node scripts/build.mjs --local    ships public/addresses.31337.json as well, for a local anvil
//   --addresses <file> --out <dir>    used by the end-to-end test
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { csp, headersFor } from './headers.mjs';

const ADMIN = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (name) => (argv.includes(name) ? resolve(argv[argv.indexOf(name) + 1]) : null);
const out = opt('--out') ?? join(ADMIN, 'dist');
if (out === ADMIN || !out.startsWith(join(ADMIN, 'dist')) && existsSync(out) && !existsSync(join(out, 'app.js'))) throw new Error(`refusing to replace ${out}`);

const files = opt('--addresses') ? [opt('--addresses')]
  : ['addresses.945.json', ...(argv.includes('--local') ? ['addresses.31337.json'] : [])].map((f) => join(ADMIN, 'public', f)).filter(existsSync);
if (!files.length) console.warn('WARNING: no deployment file. Run npm run addresses first; the page will not start without one.');
const rpcs = files.map((f) => JSON.parse(readFileSync(f, 'utf8')).rpcUrl);

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'fonts'), { recursive: true });
await build({ entryPoints: [join(ADMIN, 'src/ui/app.js')], outfile: join(out, 'app.js'), bundle: true, minify: true, format: 'esm', target: 'es2022', legalComments: 'none' });
for (const w of [400, 500, 600]) cpSync(join(ADMIN, `node_modules/@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-latin-${w}-normal.woff2`), join(out, `fonts/barlow-${w}.woff2`));
for (const f of ['style.css', 'icon.svg']) cpSync(join(ADMIN, 'public', f), join(out, f));
for (const f of files) cpSync(f, join(out, basename(f)));
const html = readFileSync(join(ADMIN, 'public/index.html'), 'utf8');
writeFileSync(join(out, 'index.html'), html.replace('<meta name="referrer"', `<meta http-equiv="Content-Security-Policy" content="${csp(rpcs, { meta: true })}">\n<meta name="referrer"`));
writeFileSync(join(out, 'vercel.json'), `${JSON.stringify({ headers: [{ source: '/(.*)', headers: Object.entries(headersFor(rpcs)).map(([key, value]) => ({ key, value })) }] }, null, 2)}\n`);
console.log(`built ${out} for ${files.map((f) => basename(f)).join(', ') || 'no deployment'}`);
