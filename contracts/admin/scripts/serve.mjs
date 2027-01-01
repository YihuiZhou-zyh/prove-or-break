// Small static server for dist/, on 127.0.0.1 only, with the security headers of the page.
//   node scripts/serve.mjs [--dir dist] [--port 4173]
import { readFileSync, readdirSync } from 'node:fs';
import http from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { headersFor } from './headers.mjs';

const TYPE = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

export function createServer(dir) {
  // Only files that exist now can be asked for, so no request path ever reaches the file system.
  const files = new Map(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && TYPE[extname(f.name)])
    .map((f) => { const full = join(f.parentPath, f.name); return [full.slice(dir.length).replaceAll('\\', '/'), full]; }));
  const rpcs = [...files].filter(([p]) => /^\/addresses\.\d+\.json$/.test(p)).map(([, f]) => JSON.parse(readFileSync(f, 'utf8')).rpcUrl);
  const headers = headersFor(rpcs);
  return http.createServer((req, res) => {
    const end = (status, body = '', type = 'text/plain') => { res.writeHead(status, { ...headers, 'Content-Type': type }); res.end(req.method === 'HEAD' ? '' : body); };
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '')) return end(421, 'wrong host');
    if (!['GET', 'HEAD'].includes(req.method)) return end(405, 'GET only');
    const path = req.url.split('?')[0];
    const file = files.get(path === '/' ? '/index.html' : path);
    return file ? end(200, readFileSync(file), TYPE[extname(file)]) : end(404, 'not found');
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
  const dir = resolve(opt('--dir', join(dirname(fileURLToPath(import.meta.url)), '../dist')));
  const server = createServer(dir);
  server.listen(Number(opt('--port', '4173')), '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}`));
}
