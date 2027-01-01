// A private anvil with the real deployment, the built page behind its real headers, and a headless Chrome whose
// wallet is a test provider. Everything is started here, and only these processes are stopped.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import puppeteer from 'puppeteer-core';
import { createPublicClient, createWalletClient, http } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { createServer } from '../../scripts/serve.mjs';
import { firstBlock, fromLog, verify } from '../../scripts/write-addresses.mjs';
import { ABI } from '../../src/lib/contracts.js';
import { readFileSync } from 'node:fs';

const run = promisify(execFile);
const ADMIN = join(dirname(fileURLToPath(import.meta.url)), '../..');
const CONTRACTS = join(ADMIN, '..');
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const account = (i) => mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex: i }); // anvil's public dev keys
const names = ['deployer', 'admin', 'guardian', 'pricing', 'rate', 'tank', 'treasury', 'limits', 'compliance', 'vip', 'result', 'relayer', 'v1', 'v2', 'v3', 'user', 'boss', 'nobody', 'newAdmin', 'spare'];
export const who = Object.fromEntries(names.map((n, i) => [n, account(i)]));

async function freePort() {
  const s = net.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  s.close();
  return port === 8545 ? freePort() : port;
}

export async function startChain() {
  const dir = mkdtempSync(join(tmpdir(), 'admin-e2e-'));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const anvil = spawn('anvil', ['--host', '127.0.0.1', '--port', String(port), '--chain-id', '31337', '--hardfork', 'cancun', '--accounts', '20', '--balance', '1000', '--silent'], { stdio: 'ignore' });
  const close = async () => { if (anvil.exitCode === null) { anvil.kill('SIGTERM'); await once(anvil, 'exit'); } rmSync(dir, { recursive: true, force: true }); };
  try {
    const rpc = createPublicClient({ chain: foundry, transport: http(url), cacheTime: 0, pollingInterval: 50 });
    for (let i = 0; ; i++) { try { await rpc.getChainId(); break; } catch (e) { if (i > 100) throw e; await sleep(50); } }
    const key = (a) => `0x${Buffer.from(a.getHdKey().privateKey).toString('hex')}`;
    const { stdout } = await run('forge', ['script', 'script/Deploy.s.sol', '--rpc-url', url, '--broadcast', '--slow'], { cwd: CONTRACTS, maxBuffer: 1 << 26, env: {
      PATH: process.env.PATH, HOME: process.env.HOME, FOUNDRY_OUT: join(ADMIN, '.forge/deploy-out'), FOUNDRY_CACHE_PATH: join(ADMIN, '.forge/deploy-cache'), FOUNDRY_BROADCAST: join(dir, 'broadcast'),
      DEPLOYER_PRIVATE_KEY: key(who.deployer), VALIDATORS: [who.v1, who.v2, who.v3].map((a) => a.address).join(','), ADMIN: who.admin.address, GUARDIAN: who.guardian.address, PRICING: who.pricing.address,
      RATE_SETTER: who.rate.address, TANK_MANAGER: who.tank.address, TREASURY_MANAGER: who.treasury.address, LIMITS_MANAGER: who.limits.address, COMPLIANCE: who.compliance.address, VIP_MANAGER: who.vip.address,
      RESULT_ADMIN: who.result.address, RELAYER: who.relayer.address, TANK_FUND: String(2n * 10n ** 18n), MOCK_MINT: String(10n ** 12n) } });
    const block = firstBlock(JSON.parse(readFileSync(join(dir, 'broadcast/Deploy.s.sol/31337/run-latest.json'), 'utf8')));
    const json = fromLog(stdout, { rpcUrl: url, deployBlock: block });
    await verify(json);
    const file = join(dir, 'addresses.31337.json');
    writeFileSync(file, JSON.stringify(json));
    const at = json.contracts;
    const read = (c, fn, ...args) => rpc.readContract({ address: at[c], abi: ABI[c], functionName: fn, args });
    return {
      dir, url, rpc, at, file, json, read, close,
      req: (method, ...params) => rpc.request({ method, params }),
      now: async () => (await rpc.getBlock()).timestamp,
      async advance(seconds) { await rpc.request({ method: 'evm_increaseTime', params: [seconds] }); await rpc.request({ method: 'evm_mine', params: [] }); },
      /** A plain transaction outside the page. `gas` skips estimation, so that a refusal is mined. -> receipt */
      async write(from, c, fn, args = [], { gas, value } = {}) {
        const wallet = createWalletClient({ account: from, chain: foundry, transport: http(url) });
        const hash = await wallet.writeContract({ address: at[c], abi: ABI[c], functionName: fn, args, gas, value });
        return rpc.waitForTransactionReceipt({ hash });
      },
    };
  } catch (e) { await close(); throw e; }
}

export async function startPage(chain) {
  const dist = join(chain.dir, 'dist');
  await run(process.execPath, [join(ADMIN, 'scripts/build.mjs'), '--addresses', chain.file, '--out', dist]);
  const server = createServer(dist).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { url: `http://127.0.0.1:${server.address().port}`, dist, close: () => { server.closeAllConnections(); server.close(); } };
}
export async function startBrowser() {
  if (!existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME}; set CHROME`);
  return puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', '--no-default-browser-check', '--force-color-profile=srgb'] });
}

/** One browser tab with its own wallet. The wallet lives here in Node; the page only sees an EIP-1193 provider. */
export async function openTab(browser, url, chain, { account: first = null, chainId = 31337, width = 1440, height = 900, theme = 'light', legacy = false } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 1, hasTouch: width < 500, isMobile: width < 500 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
  const wallet = { account: first, chainId, known: new Set(), reject: null, beforeSend: null, sent: [], calls: [] };
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/addresses\.945\.json|404/.test(m.text() + m.location().url)) problems.push(`console: ${m.text()}`); });
  const emit = (event, value) => page.evaluate((e, v) => window.__emit(e, v), event, value);
  await page.exposeFunction('__wallet', async (method, params) => {
    wallet.calls.push(method);
    const no = (code, message) => ({ error: { code, message } });
    if (wallet.reject === method) return no(4001, 'User rejected the request.');
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return { result: wallet.account ? [wallet.account.address.toLowerCase()] : [] };
    if (method === 'eth_chainId') return { result: `0x${wallet.chainId.toString(16)}` };
    if (method === 'wallet_switchEthereumChain') {
      const id = Number(params[0].chainId);
      if (!wallet.known.has(id)) return no(4902, 'Unrecognized chain ID');
      wallet.chainId = id; setTimeout(() => emit('chainChanged', params[0].chainId), 20); return { result: null };
    }
    if (method === 'wallet_addEthereumChain') { wallet.added = params[0]; wallet.chainId = Number(params[0].chainId); wallet.known.add(wallet.chainId); setTimeout(() => emit('chainChanged', params[0].chainId), 20); return { result: null }; }
    if (method === 'eth_sendTransaction') {
      await wallet.beforeSend?.(params[0]);
      wallet.sent.push(params[0]);
      try { return { result: await chain.rpc.request({ method: 'eth_sendTransaction', params }) }; } catch (e) { return no(-32000, e.details ?? e.message); }
    }
    return no(4200, `unsupported ${method}`);
  });
  await page.evaluateOnNewDocument((isLegacy) => {
    const listeners = {};
    const provider = {
      request: async ({ method, params = [] }) => { const r = await window.__wallet(method, params); if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code }); return r.result; },
      on: (e, f) => { (listeners[e] ??= new Set()).add(f); }, removeListener: (e, f) => { listeners[e]?.delete(f); },
    };
    window.__emit = (e, v) => { for (const f of [...(listeners[e] ?? [])]) f(v); };
    if (isLegacy) { window.ethereum = provider; return; }
    const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info: { uuid: 'test-wallet', name: '测试钱包', rdns: 'test.wallet', icon: '' }, provider }) }));
    window.addEventListener('eip6963:requestProvider', announce);
  }, legacy);
  await page.goto(url);

  const tab = {
    page, wallet, problems, emit,
    text: (sel = 'body') => page.$eval(sel, (e) => e.innerText),
    async waitText(re, sel = 'body', timeout = 15_000) {
      const end = Date.now() + timeout;
      let last = '';
      while (Date.now() < end) { last = await page.$eval(sel, (e) => e.innerText).catch(() => ''); if (re.test(last)) return last; await sleep(60); }
      throw new Error(`timed out waiting for ${re} in ${sel}; it says:\n${last.slice(0, 1200)}`);
    },
    go: async (hashName) => { await page.evaluate((x) => { location.hash = x; }, hashName); await page.waitForSelector('#main'); await sleep(50); },
    /** Click the enabled button with this text inside the first element that matches `scope` and contains `near`. */
    async click(label, { scope = 'body', near = null, timeout = 10_000 } = {}) {
      const end = Date.now() + timeout;
      let why = '';
      while (Date.now() < end) {
        why = await page.evaluate((l, s, n) => {
          const boxes = [...document.querySelectorAll(s)].filter((b) => !n || b.innerText.includes(n));
          const all = boxes.flatMap((b) => [...b.querySelectorAll('button')]).filter((b) => b.innerText.trim() === l);
          const ok = all.find((b) => !b.disabled);
          if (!ok) return all.length ? `disabled: ${all[0].title}` : 'no such button';
          ok.click(); return '';
        }, label, scope, near);
        if (!why) return;
        await sleep(60);
      }
      throw new Error(`button ${label} (${near ?? scope}): ${why}`);
    },
    buttonState: (label, scope = 'body', near = null) => page.evaluate((l, s, n) => { const b = [...document.querySelectorAll(s)].filter((x) => !n || x.innerText.includes(n)).flatMap((x) => [...x.querySelectorAll('button')]).find((x) => x.innerText.trim() === l); return b ? { disabled: b.disabled, title: b.title } : null; }, label, scope, near),
    async fill(key, value) { await page.waitForSelector(`#f-${key}`); await page.$eval(`#f-${key}`, (e, v) => { e.value = v; e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); }, value); },
    async confirm(phrase) { await page.waitForSelector('#confirm'); await page.type('#confirm', phrase); },
    async login(label = '用 测试钱包 登录') { await tab.click(label); await page.waitForSelector('.who .hex'); await tab.waitText(/^(?![\s\S]*正在读取角色)/, '.who'); },
    async as(acct) { wallet.account = acct; await emit('accountsChanged', [acct.address]); await tab.waitText(new RegExp(acct.address.slice(-4)), '.who'); await tab.waitText(/^(?![\s\S]*正在读取角色)/, '.who'); },
    next: () => tab.click('下一步：核对', { scope: 'dialog' }),
    review: () => tab.waitText(/模拟结果/, 'dialog'),
    done: async () => { await tab.click('完成', { scope: 'dialog' }); },
    shot: (file, o = {}) => page.screenshot({ path: file, ...o }),
    close: () => context.close(),
  };
  return tab;
}
