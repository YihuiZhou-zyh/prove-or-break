import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generatePrivateKey } from 'viem/accounts';
import { createServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { RateLimiter, Gate, ipKey } from '../src/ratelimit.js';
import { createLogger, silentLogger } from '../src/log.js';
import { PublicError } from '../src/errors.js';

const GATEWAY = '0x00000000000000000000000000000000000000aa';
const env = (over = {}) => ({ CHAIN_ID: '31337', RPC_URL: 'http://127.0.0.1:1', GATEWAY_ADDRESS: GATEWAY,
  RELAYER_PRIVATE_KEY: generatePrivateKey(), ...over });

async function serve(t, { service = {}, config = {}, log = silentLogger } = {}) {
  const server = createServer({
    service: { quote: async (b) => ({ body: b }), relay: async (b) => ({ status: 202, body: b }),
      status: async (id) => ({ body: { id } }), health: async () => ({ body: { ok: true } }), ...service },
    config: { ...loadConfig(env({ CORS_ORIGINS: 'https://game.example' }), []), ...config },
    log,
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}
const post = (url, body, headers = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });

test('CORS: only listed origins get through, and there is no wildcard', async (t) => {
  const url = await serve(t);
  const ok = await fetch(url + '/health', { headers: { origin: 'https://game.example' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://game.example');
  const bad = await fetch(url + '/health', { headers: { origin: 'https://evil.example' } });
  assert.equal(bad.status, 403);
  assert.equal(bad.headers.get('access-control-allow-origin'), null);
  const preflight = await fetch(url + '/relay', { method: 'OPTIONS', headers: { origin: 'https://game.example' } });
  assert.equal(preflight.status, 204);
});

test('oversized, mistyped and malformed bodies are refused', async (t) => {
  const url = await serve(t);
  assert.equal((await post(url + '/relay', JSON.stringify('x'.repeat(9000)))).status, 413);
  assert.equal((await post(url + '/relay', '{')).status, 400);
  assert.equal((await post(url + '/relay', '{}', { 'content-type': 'text/plain' })).status, 415);
});

test('a chunked body without a length is cut off at the limit', async (t) => {
  const url = new URL(await serve(t));
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ host: url.hostname, port: url.port, path: '/relay', method: 'POST',
      headers: { 'content-type': 'application/json' } }, (res) => { resolve(res.statusCode); res.resume(); req.destroy(); });
    req.on('error', reject);
    for (let i = 0; i < 10; i++) req.write('x'.repeat(1000));
  });
  assert.equal(status, 413);
});

test('only the four endpoints exist; administrative paths are not found', async (t) => {
  const url = await serve(t);
  for (const p of ['/', '/admin', '/pause', '/blacklist', '/call', '/relay/', '/constructor', '/__proto__']) {
    assert.equal((await post(url + p, '{}')).status, 404, p);
    assert.equal((await fetch(url + p)).status, 404, p);
  }
});

test('internal errors reach neither the client nor the log', async (t) => {
  const lines = [];
  const url = await serve(t, { log: createLogger((l) => lines.push(l)),
    service: { health: async () => { throw new Error('key 0xsecret at https://rpc.example/token'); } } });
  const res = await fetch(url + '/health');
  assert.equal(res.status, 500);
  const text = await res.text();
  assert.doesNotMatch(text + lines.join(''), /secret|rpc\.example/);
  assert.match(text, /internal/);
});

test('a slow request times out', async (t) => {
  const url = await serve(t, { config: { requestTimeoutMs: 50 }, service: { health: () => new Promise(() => {}) } });
  assert.equal((await fetch(url + '/health')).status, 504);
});

test('requests are limited per IP', async (t) => {
  const url = await serve(t, { config: { ipLimit: { capacity: 2, refillPerSec: 0.01 } } });
  assert.equal((await fetch(url + '/health')).status, 200);
  assert.equal((await fetch(url + '/health')).status, 200);
  const res = await fetch(url + '/health');
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get('retry-after')) > 0);
});

test('X-Forwarded-For is ignored unless a proxy is trusted, and then only its last hop counts', async (t) => {
  const limit = { capacity: 1, refillPerSec: 0.01 };
  const get = (url, xff) => fetch(url + '/health', { headers: { 'x-forwarded-for': xff } }).then((r) => r.status);
  const direct = await serve(t, { config: { ipLimit: limit } });
  assert.deepEqual([await get(direct, '1.1.1.1'), await get(direct, '2.2.2.2')], [200, 429]);
  const proxied = await serve(t, { config: { ipLimit: limit, trustProxy: true } });
  assert.deepEqual([await get(proxied, '9.9.9.9, 1.1.1.1'), await get(proxied, '8.8.8.8, 1.1.1.1'), await get(proxied, '1.1.1.2')], [200, 429, 200]);
});

test('the service learns the caller as an IPv4 address or an IPv6 /64, and nothing finer', async (t) => {
  const seen = [];
  const url = await serve(t, { config: { trustProxy: true }, service: { relay: async (b, { ip }) => { seen.push(ip); return { body: {} }; } } });
  for (const xff of ['198.51.100.4', '2001:db8:1:2:aaaa::1', '2001:db8:1:2:bbbb::2', '2001:db8:1:3::1']) await post(url + '/relay', '{}', { 'x-forwarded-for': xff });
  assert.equal(seen[0], '198.51.100.4');
  assert.equal(seen[1], seen[2]);
  assert.notEqual(seen[1], seen[3]);
});

test('the rate limiter refills and its map stays bounded', () => {
  let now = 0;
  const r = new RateLimiter({ capacity: 1, refillPerSec: 1, maxKeys: 3, now: () => now });
  assert.equal(r.take('a'), 0);
  assert.equal(r.take('a'), 1);
  now += 1000;
  assert.equal(r.take('a'), 0);
  for (let i = 0; i < 100; i++) r.take('k' + i);
  assert.equal(r.buckets.size, 3);
  assert.equal(ipKey('2001:db8:1:2:3:4:5:6'), ipKey('2001:db8:1:2::9'));
  assert.notEqual(ipKey('2001:db8:1:2::9'), ipKey('2001:db8:1:3::9'));
  assert.equal(ipKey('::ffff:10.0.0.1'), '10.0.0.1');
});

test('the gate bounds both running and waiting work', async () => {
  const g = new Gate(1, 1);
  const full = () => new PublicError(503, 'busy', '');
  let release;
  const first = g.run(() => new Promise((r) => { release = r; }), full);
  const second = g.run(async () => 2, full);
  await assert.rejects(g.run(async () => 3, full), { code: 'busy' });
  release(1);
  assert.deepEqual(await Promise.all([first, second]), [1, 2]);
  assert.equal(await g.run(async () => 4, full), 4);
  assert.equal(g.active, 0);
});

test('configuration: chains, key sources, RPC and CORS are checked', (t) => {
  assert.equal(loadConfig(env(), []).host, '127.0.0.1');
  for (const id of ['1', '964', '0', 'x', '']) assert.throws(() => loadConfig(env({ CHAIN_ID: id }), []), /CHAIN_ID/);
  assert.throws(() => loadConfig(env(), ['--key=0x1']), /no command-line arguments/);
  assert.throws(() => loadConfig(env({ RPC_URL: 'http://rpc.example' }), []), /https/);
  for (const o of ['*', 'null', 'https://a.example/', 'a.example']) assert.throws(() => loadConfig(env({ CORS_ORIGINS: o }), []), /CORS/);
  assert.throws(() => loadConfig(env({ RELAYER_PRIVATE_KEY: '' }), []), /exactly one/);
  const bad = 'f'.repeat(64);
  assert.throws(() => loadConfig(env({ RELAYER_PRIVATE_KEY: bad }), []), (e) => !e.message.includes(bad));

  const dir = mkdtempSync(join(tmpdir(), 'relayer-key-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'key');
  writeFileSync(file, generatePrivateKey() + '\n', { mode: 0o600 });
  const fromFile = env({ RELAYER_PRIVATE_KEY: '', RELAYER_KEY_FILE: file });
  assert.match(loadConfig(fromFile, []).account.address, /^0x/);
  chmodSync(file, 0o644);
  assert.throws(() => loadConfig(fromFile, []), /0600/);
});
