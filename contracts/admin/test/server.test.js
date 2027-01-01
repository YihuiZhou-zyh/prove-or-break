import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { csp } from '../scripts/headers.mjs';
import { createServer } from '../scripts/serve.mjs';
import { firstBlock, fromLog } from '../scripts/write-addresses.mjs';
import { A } from './fixtures.js';

const get = (port, path, { host = `127.0.0.1:${port}`, method = 'GET' } = {}) => new Promise((ok, no) => { http.request({ port, path, method, host: '127.0.0.1', headers: { host } }, (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => ok({ status: r.statusCode, headers: r.headers, body: b })); }).on('error', no).end(); });

test('CSP: nothing inline, only self and the RPC, no framing', () => {
  const p = csp(['https://test.chain.opentensor.ai/x']);
  assert.doesNotMatch(p, /unsafe|\*/);
  assert.match(p, /connect-src 'self' https:\/\/test\.chain\.opentensor\.ai;/);
  for (const d of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"]) assert.ok(p.includes(d), d);
});
test('server: headers on every answer, known files only, local host names only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'admin-serve-'));
  writeFileSync(join(dir, 'index.html'), 'hi');
  writeFileSync(join(dir, 'secret.env'), 'no');
  writeFileSync(join(dir, 'addresses.945.json'), JSON.stringify({ rpcUrl: 'https://rpc.example/path' }));
  const server = createServer(dir).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  try {
    const ok = await get(port, '/?addresses=evil');
    assert.equal(ok.body, 'hi');
    assert.match(ok.headers['content-security-policy'], /connect-src 'self' https:\/\/rpc\.example;/);
    for (const [path, status] of [['/secret.env', 404], ['/../package.json', 404], ['/%2e%2e/package.json', 404]]) { const r = await get(port, path); assert.equal(r.status, status, path); assert.ok(r.headers['content-security-policy']); }
    assert.equal((await get(port, '/', { host: 'evil.example' })).status, 421);
    assert.equal((await get(port, '/', { method: 'POST' })).status, 405);
  } finally { server.close(); rmSync(dir, { recursive: true }); }
});
test('the deployment log becomes an address file', () => {
  const names = ['PET_ACCESS_MANAGER', 'MOCK_USD', 'PBUSD', 'RESERVE_POOL', 'TREASURY', 'INTENT_VERIFIER', 'DELEGATION_REGISTRY', 'ACCOUNT_POLICY', 'FEE_ORACLE', 'GAS_TANK', 'ACTION_LEDGER', 'RESULT_ORACLE', 'PRIZE_POOL', 'PET_GATEWAY'];
  const log = `== Logs ==\n  CHAIN_ID=945\n${names.map((n, i) => `  ${n}=${A(i)}`).join('\n')}\n`;
  const j = fromLog(log, { rpcUrl: 'https://x.example', deployBlock: 7 });
  assert.equal(j.contracts.PetGateway, A(13));
  assert.throws(() => fromLog(log.replace(/.*GAS_TANK.*\n/, ''), { rpcUrl: 'https://x.example', deployBlock: 7 }), /GasTank/);
  assert.equal(firstBlock({ receipts: [{ blockNumber: '0x1f' }, { blockNumber: '0x10' }] }), 16);
});
