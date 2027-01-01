import { createHmac } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { isAddress, getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

/** Only the Bittensor EVM testnet and a local anvil. Mainnet is deliberately not possible. */
export const ALLOWED_CHAIN_IDS = [945, 31337];

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

export function loadConfig(env = process.env, argv = process.argv.slice(2)) {
  if (argv.length) throw new Error('the relayer takes no command-line arguments; use environment variables');

  const chainId = int(env, 'CHAIN_ID', undefined, 1, 2 ** 31);
  if (!ALLOWED_CHAIN_IDS.includes(chainId)) {
    throw new Error(`CHAIN_ID must be one of ${ALLOWED_CHAIN_IDS.join(', ')}`);
  }

  if (!URL.canParse(required(env, 'RPC_URL'))) throw new Error('RPC_URL is not a valid URL');
  const rpcUrl = new URL(env.RPC_URL);
  const rpcLocal = LOOPBACK.has(rpcUrl.hostname.replace(/^\[|\]$/g, ''));
  if (rpcUrl.protocol !== 'https:' && !(rpcUrl.protocol === 'http:' && rpcLocal)) {
    throw new Error('RPC_URL must be https, or http on a loopback address');
  }

  const corsOrigins = (env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const o of corsOrigins) {
    if (o === '*' || o === 'null' || !URL.canParse(o) || new URL(o).origin !== o) {
      throw new Error('CORS_ORIGINS must list exact origins such as https://example.com');
    }
  }

  return {
    chainId,
    rpcUrl: rpcUrl.href,
    gateway: address(env, 'GATEWAY_ADDRESS'),
    ...loadAccount(env),
    dbPath: env.DB_PATH || 'relayer.db',
    host: env.HOST || '127.0.0.1',
    port: int(env, 'PORT', 8945, 0, 65535),
    corsOrigins,
    trustProxy: env.TRUST_PROXY === '1',
    // Blocks on top of (and including) the one that mined a transaction before we call it final.
    confirmations: int(env, 'CONFIRMATIONS', chainId === 945 ? 6 : 2, 1, 1000),
    pollMs: int(env, 'POLL_MS', chainId === 945 ? 3000 : 250, 20, 60_000),
    stuckMs: int(env, 'STUCK_MS', 60_000, 50, 3_600_000),
    rebroadcastMs: int(env, 'REBROADCAST_MS', 20_000, 50, 3_600_000),
    maxInFlight: int(env, 'MAX_IN_FLIGHT', 8, 1, 64),
    maxQueued: int(env, 'MAX_QUEUED', 200, 1, 10_000),
    // Hard ceiling on what we ever bid, on top of the tank's own gas price ceiling.
    maxGasPrice: gwei(env, 'MAX_GAS_PRICE_GWEI', 200),
    priorityFee: gwei(env, 'PRIORITY_FEE_GWEI', 1),
    // Stop sending before the relayer is too poor to replace its own stuck transactions.
    minRelayerBalance: gwei(env, 'MIN_RELAYER_BALANCE_GWEI', 10_000_000),
    minDeadlineSec: int(env, 'MIN_DEADLINE_SEC', 30, 1, 3600),
    maxDeadlineSec: int(env, 'MAX_DEADLINE_SEC', 3600, 30, 86_400),
    // Never send a transaction whose deadline could pass before the next block or so.
    sendMarginSec: int(env, 'SEND_MARGIN_SEC', chainId === 945 ? 24 : 2, 0, 600),
    rpcTimeoutMs: int(env, 'RPC_TIMEOUT_MS', 10_000, 100, 60_000),
    requestTimeoutMs: int(env, 'REQUEST_TIMEOUT_MS', 20_000, 100, 120_000),
    // Sponsored actions per IPv4 address (or IPv6 /64) and UTC day, and the largest part of the
    // tank's daily free budget that may go in any 60 minutes.
    freePerIpPerDay: int(env, 'FREE_PER_IP_PER_DAY', 10, 1, 1_000_000),
    freeHourlySharePct: int(env, 'FREE_HOURLY_SHARE_PCT', 20, 1, 100),
    maxRevertsPerDay: int(env, 'MAX_REVERTS_PER_DAY', 3, 1, 1000),
    maxBodyBytes: 8192,
    ipLimit: { capacity: int(env, 'IP_BURST', 20, 1, 10_000), refillPerSec: int(env, 'IP_PER_MIN', 60, 1, 60_000) / 60 },
    userLimit: { capacity: int(env, 'USER_BURST', 6, 1, 10_000), refillPerSec: int(env, 'USER_PER_MIN', 12, 1, 60_000) / 60 },
  };
}

function loadAccount(env) {
  const inline = env.RELAYER_PRIVATE_KEY;
  const file = env.RELAYER_KEY_FILE;
  if (Boolean(inline) === Boolean(file)) {
    throw new Error('set exactly one of RELAYER_PRIVATE_KEY and RELAYER_KEY_FILE');
  }
  let key = inline;
  if (file) {
    const st = statSync(file);
    if (!st.isFile() || (st.mode & 0o077) !== 0) {
      throw new Error('RELAYER_KEY_FILE must be a regular file with mode 0600');
    }
    key = readFileSync(file, 'utf8');
  }
  // Do not leave the key where a child process or a crash dump of the environment would show it.
  if (env === process.env) delete process.env.RELAYER_PRIVATE_KEY;
  key = key.trim();
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(key)) throw new Error('the relayer key is not a 32-byte hex private key');
  key = key.replace(/^0x/, '').toLowerCase();
  try {
    return {
      account: privateKeyToAccount(`0x${key}`),
      // Mixed into the IP hashes, so a stolen database alone cannot be searched for addresses.
      ipSecret: createHmac('sha256', key).update('relayer ip hash v1').digest('hex'),
    };
  } catch {
    throw new Error('the relayer key is not a valid private key'); // never echo the original error
  }
}

function required(env, name) {
  if (!env[name]) throw new Error(`${name} is required`);
  return env[name];
}

function address(env, name) {
  const v = required(env, name);
  if (!isAddress(v, { strict: false }) || /^0x0{40}$/i.test(v)) throw new Error(`${name} is not a valid address`);
  return getAddress(v);
}

function int(env, name, fallback, min, max) {
  const raw = env[name] || (fallback === undefined ? required(env, name) : String(fallback));
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(n >= min && n <= max)) throw new Error(`${name} must be an integer from ${min} to ${max}`);
  return n;
}

function gwei(env, name, fallback) {
  return BigInt(int(env, name, fallback, 0, Number.MAX_SAFE_INTEGER)) * 1_000_000_000n;
}
