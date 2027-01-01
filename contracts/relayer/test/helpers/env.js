// A local anvil with the real contracts, deployed by contracts/script/Deploy.s.sol, and the real
// relayer process in front of it. Everything is started here and only these processes are stopped.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createPublicClient, createWalletClient, http, parseAbi, parseEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { createRelayerClient } from '../../client.js';

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
export const RELAYER_DIR = join(here, '..', '..');
export const CONTRACTS_DIR = join(RELAYER_DIR, '..');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const newAccount = () => {
  const key = generatePrivateKey();
  return Object.assign(privateKeyToAccount(key), { key });
};

/** A reason to skip, or null when the contracts can be built and run here. */
export async function unavailable() {
  for (const tool of ['forge', 'anvil']) {
    try {
      await run(tool, ['--version']);
    } catch {
      return `${tool} is not installed; integration tests against the real contracts were NOT run`;
    }
  }
  return null;
}

async function freePort() {
  const s = net.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  s.close();
  return port;
}

export const ADMIN_ABI = parseAbi([
  'function blacklist(address,bytes32)', 'function unblacklist(address,bytes32)', 'function setVip(address,uint8,uint64)',
  'function pause()', 'function revokeSession(address)', 'function mint(address,uint256)', 'function approve(address,uint256) returns (bool)',
  'function deposit(uint256,address) returns (uint256)', 'function balanceOf(address) view returns (uint256)', 'function nonces(address) view returns (uint256)',
  'function fund(uint256,uint256)', 'function submitResult(uint256,bytes32,uint256,bytes[])', 'function leafOf(uint256,address,uint256) view returns (bytes32)',
  'event ActionRecorded(address indexed user, uint8 indexed kind, bytes32 indexed ref, address signer, uint256 nonce)',
  'event Settled(address indexed user, address indexed submitter, uint8 indexed op, uint256 nonce, uint256 fee, uint256 gasCost, bool subsidised)',
  'event Reimbursed(address indexed relayer, uint256 gasUsed, uint256 amount, bool subsidised)',
]);

export async function startEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'relayer-it-'));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const anvil = spawn('anvil', ['--host', '127.0.0.1', '--port', String(port), '--chain-id', '31337', '--hardfork', 'cancun',
    '--base-fee', '0', '--accounts', '1', '--silent'], { stdio: 'ignore' });
  const children = new Set([anvil]);
  const rpc = createPublicClient({ chain: foundry, transport: http(url), cacheTime: 0, pollingInterval: 50 });
  const req = (method, ...params) => rpc.request({ method, params });
  for (let i = 0; ; i++) {
    try { await rpc.getChainId(); break; } catch (e) { if (i > 100) throw e; await sleep(50); }
  }

  const env = {
    dir, url, rpc, req,
    fund: (a, eth = '100') => req('anvil_setBalance', a, `0x${parseEther(eth).toString(16)}`),
    mine: (n = 1) => req('anvil_mine', `0x${n.toString(16)}`),
    now: async () => (await rpc.getBlock()).timestamp,

    /** Runs the project's own deployment script. Build output goes to the temp folder. */
    async deploy(vars = {}) {
      const deployer = newAccount();
      const relayer = newAccount();
      const validators = [newAccount(), newAccount()];
      await env.fund(deployer.address);
      await env.fund(relayer.address, '5');
      const { stdout } = await run('forge', ['script', 'script/Deploy.s.sol', '--rpc-url', url, '--broadcast', '--slow'], {
        cwd: CONTRACTS_DIR, maxBuffer: 64 * 1024 * 1024,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, FOUNDRY_OUT: join(dir, 'out'), FOUNDRY_CACHE_PATH: join(dir, 'cache'),
          FOUNDRY_BROADCAST: join(dir, 'broadcast'), DEPLOYER_PRIVATE_KEY: deployer.key, VALIDATORS: validators.map((v) => v.address).join(','),
          RELAYER: relayer.address, TANK_FUND: String(parseEther('2')), MOCK_MINT: String(10n ** 12n), ...vars },
      });
      const at = Object.fromEntries([...stdout.matchAll(/^\s*([A-Z_]+)=(0x[0-9a-fA-F]{40})\s*$/gm)].map((m) => [m[1], m[2]]));
      if (!at.PET_GATEWAY) throw new Error('the deployment script printed no PET_GATEWAY address');
      const wallet = createWalletClient({ account: deployer, chain: foundry, transport: http(url) });
      const sys = {
        at, deployer, relayer, validators,
        read: (name, functionName, ...args) => rpc.readContract({ address: at[name], abi: ADMIN_ABI, functionName, args }),
        /** A direct transaction by the deployer (who holds the role) or by `from`. Waits for it. */
        async write(name, functionName, args = [], from) {
          if (from) await env.fund(from.address, '1');
          const hash = await wallet.writeContract({ address: at[name], abi: ADMIN_ABI, functionName, args, ...(from && { account: from }) });
          const r = await rpc.waitForTransactionReceipt({ hash });
          if (r.status !== 'success') throw new Error(`${functionName} reverted`);
        },
        async givePbUSD(to, amount) {
          await sys.write('MOCK_USD', 'approve', [at.RESERVE_POOL, amount]);
          await sys.write('RESERVE_POOL', 'deposit', [amount, to]);
        },
        pbusd: (a) => sys.read('PBUSD', 'balanceOf', a),
        nonce: (a) => sys.read('INTENT_VERIFIER', 'nonces', a),
        txCount: () => rpc.getTransactionCount({ address: relayer.address }),
      };
      return sys;
    },

    /** Starts `node src/main.js` as its own process, like an operator would. */
    async relayer(sys, { db = join(dir, `${sys.relayer.address}.db`), ...vars } = {}) {
      const child = spawn(process.execPath, ['src/main.js'], { cwd: RELAYER_DIR, stdio: ['ignore', 'ignore', 'pipe'], env: {
        PATH: process.env.PATH, CHAIN_ID: '31337', RPC_URL: url, GATEWAY_ADDRESS: sys.at.PET_GATEWAY, RELAYER_PRIVATE_KEY: sys.relayer.key,
        DB_PATH: db, PORT: '0', POLL_MS: '50', IP_BURST: '10000', IP_PER_MIN: '60000', USER_BURST: '1000', USER_PER_MIN: '60000',
        // The suite is one IP with many users. The free limits have a test of their own.
        FREE_PER_IP_PER_DAY: '100000', FREE_HOURLY_SHARE_PCT: '100',
        // anvil's base fee drifts to nothing on idle blocks; a 10 gwei tip gives the price chain 945 has.
        PRIORITY_FEE_GWEI: '10', ...vars } });
      children.add(child);
      const logs = [];
      const exited = once(child, 'exit').then(([code]) => { children.delete(child); return code; });
      const listening = new Promise((resolve) => {
        createInterface({ input: child.stderr }).on('line', (line) => {
          logs.push(line);
          try { const l = JSON.parse(line); if (l.event === 'listening') resolve(l.port); } catch { /* not ours */ }
        });
      });
      const relayPort = await Promise.race([listening, exited.then(() => null)]);
      if (relayPort === null) return { child, logs, exitCode: await exited };
      const base = `http://127.0.0.1:${relayPort}`;
      const client = createRelayerClient({ url: base, chainId: 31337, verifier: sys.at.INTENT_VERIFIER, gateway: sys.at.PET_GATEWAY, token: sys.at.PBUSD });
      return {
        child, logs, base, client,
        kill: async () => { child.kill('SIGKILL'); await exited; },
        stop: async () => { child.kill('SIGTERM'); return exited; },
      };
    },

    async close() {
      const all = [...children];
      for (const c of all) c.kill('SIGKILL');
      await Promise.all(all.map((c) => (c.exitCode === null && c.signalCode === null ? once(c, 'exit') : null)));
      rmSync(dir, { recursive: true, force: true });
    },
    artifact: (file, name) => JSON.parse(readFileSync(join(dir, 'out', file, `${name}.json`), 'utf8')),
  };
  return env;
}
