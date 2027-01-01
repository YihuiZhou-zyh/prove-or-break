// Reads. All numbers of one refresh come from the same block, so reserve and supply can be compared.
import { createPublicClient, defineChain, http, isAddressEqual } from 'viem';
import { ABI, CONTRACT_NAMES, MANAGED, PAUSABLE, RESTRICTED, ROLE, selectorOf } from './contracts.js';
import { OPS, PUBLIC_ROLE, TIERS } from './types.js';

export const CHAIN_NAMES = { 945: 'Bittensor 测试网', 31337: '本地测试链' };
export function chainOf(deployment) {
  return defineChain({
    id: deployment.chainId, name: deployment.chainId === 945 ? 'Bittensor EVM Testnet' : 'Local test chain',
    nativeCurrency: { name: 'TAO', symbol: 'TAO', decimals: 18 }, rpcUrls: { default: { http: [deployment.rpcUrl] } },
  });
}
/** Parameters for wallet_addEthereumChain. */
export const walletChain = (d) => ({ chainId: `0x${d.chainId.toString(16)}`, chainName: chainOf(d).name, nativeCurrency: { name: 'TAO', symbol: 'TAO', decimals: 18 }, rpcUrls: [d.rpcUrl] });

export function createChain(deployment) {
  const client = createPublicClient({
    chain: chainOf(deployment), cacheTime: 0, pollingInterval: deployment.chainId === 31337 ? 300 : 3000,
    transport: http(deployment.rpcUrl, { batch: { batchSize: 40, wait: 8 }, timeout: 20_000, retryCount: 3, retryDelay: 400 }),
  });
  const { contracts } = deployment;
  const reader = (block = {}) => (contract, functionName, args = []) => client.readContract({ address: contracts[contract], abi: ABI[contract], functionName, args, ...block });
  return { client, deployment, contracts, reader, read: reader() };
}

const CONSTS = {
  PetAccessManager: ['minDelay', 'expiration'],
  ReservePool: ['MAX_REDEEM_FEE_BPS', 'MAX_MINT_LIMIT', 'MIN_REDEEM_LIMIT', 'MAX_REDEEM_LIMIT'],
  AccountPolicy: ['MAX_TIER', 'MAX_FREE_PER_DAY', 'MAX_ACTIONS_PER_DAY', 'MAX_MIN_INTERVAL'],
  FeeOracle: ['MIN_RATE', 'MAX_RATE', 'MAX_RATE_CHANGE_BPS', 'MIN_RATE_INTERVAL', 'MAX_RATE_AGE', 'MAX_PRICE', 'MAX_MARKUP_BPS'],
  GasTank: ['UNIT', 'MAX_GAS_PRICE', 'MAX_PER_TX', 'MAX_DAILY_BUDGET'],
  ResultOracle: ['MAX_VALIDATORS', 'MIN_CHALLENGE_PERIOD', 'MAX_CHALLENGE_PERIOD'],
  PetGateway: ['MAX_GAS_OVERHEAD'],
};
/** Values compiled into the contracts: read once. */
export async function loadConsts(chain) {
  const names = Object.entries(CONSTS).flatMap(([c, list]) => list.map((n) => [c, n]));
  const values = await Promise.all(names.map(([c, n]) => chain.read(c, n)));
  return Object.fromEntries(names.map(([, n], i) => [n, BigInt(values[i])]));
}

/** Code at every address, every module under our manager, and the live function table. */
export async function checkIntegrity(chain) {
  const problems = [];
  const { client, contracts, read } = chain;
  const id = await client.getChainId();
  if (id !== chain.deployment.chainId) return { ok: false, problems: [`RPC 连到的是链 ${id}，不是 ${chain.deployment.chainId}`], fnRoles: {}, closed: {} };
  const codes = await Promise.all(CONTRACT_NAMES.map((n) => client.getCode({ address: contracts[n] })));
  CONTRACT_NAMES.forEach((n, i) => { if (!codes[i] || codes[i] === '0x') problems.push(`${n} 的地址上没有合约代码`); });
  if (problems.length) return { ok: false, problems, fnRoles: {}, closed: {} };

  const fns = MANAGED.flatMap((c) => (RESTRICTED[c] ?? []).map((f) => [c, f]));
  const [authorities, closedList, roles, token, treasury, reserve] = await Promise.all([
    Promise.all(MANAGED.map((n) => read(n, 'authority').catch(() => null))),
    Promise.all(MANAGED.map((n) => read('PetAccessManager', 'isTargetClosed', [contracts[n]]))),
    Promise.all(fns.map(([c, f]) => read('PetAccessManager', 'getTargetFunctionRole', [contracts[c], selectorOf(c, f)]))),
    read('ReservePool', 'pbUSD').catch(() => null), read('ReservePool', 'treasury').catch(() => null), read('ReservePool', 'reserveToken').catch(() => null),
  ]);
  MANAGED.forEach((n, i) => {
    if (!authorities[i] || !isAddressEqual(authorities[i], contracts.PetAccessManager)) problems.push(`${n} 的权限合约不是部署文件里的 PetAccessManager`);
  });
  for (const [name, live] of [['PbUSD', token], ['Treasury', treasury], ['MockUSD', reserve]]) {
    if (!live || !isAddressEqual(live, contracts[name])) problems.push(`储备池连接的 ${name} 和部署文件不一致`);
  }
  const fnRoles = {};
  fns.forEach(([c, f], i) => {
    (fnRoles[c] ??= {})[f] = roles[i] === PUBLIC_ROLE ? PUBLIC_ROLE : Number(roles[i]);
    if (roles[i] === PUBLIC_ROLE) problems.push(`${c}.${f} 对所有人开放，任何人都能调用`);
  });
  return { ok: problems.length === 0, problems, fnRoles, closed: Object.fromEntries(MANAGED.map((n, i) => [n, closedList[i]])) };
}

/** Everything the pages show that is not derived from events. */
export async function loadState(chain, consts) {
  const { client, contracts } = chain;
  const block = await client.getBlock({ blockTag: 'latest' });
  const at = { blockNumber: block.number };
  const r = chain.reader(at);
  const many = (c, names) => Promise.all(names.map((n) => r(c, n)));
  const [pool, supply, treasuryBalance, tankBalance, limits, left, oracle, prices, minInterval, tiers, results, overheads, paused, adminCount] = await Promise.all([
    many('ReservePool', ['redeemFeeBps', 'mintLimit', 'redeemLimit', 'mintAvailable', 'redeemAvailable', 'reserves']),
    r('PbUSD', 'totalSupply'), r('PbUSD', 'balanceOf', [contracts.Treasury]),
    client.getBalance({ address: contracts.GasTank, ...at }), r('GasTank', 'limits'), r('GasTank', 'budgetLeft'),
    many('FeeOracle', ['rate', 'rateUpdatedAt', 'markupBps']),
    Promise.all(OPS.map((_, i) => r('FeeOracle', 'priceOf', [i]))),
    r('AccountPolicy', 'minInterval'), Promise.all(TIERS.map((_, i) => r('AccountPolicy', 'tierConfig', [i]))),
    many('ResultOracle', ['epoch', 'threshold', 'challengePeriod']),
    r('PetGateway', 'gasOverheads'), Promise.all(PAUSABLE.map((n) => r(n, 'paused'))), r('PetAccessManager', 'adminCount'),
  ]);
  const [redeemFeeBps, mintLimit, redeemLimit, mintAvailable, redeemAvailable, reserves] = pool;
  return {
    addresses: contracts, consts, adminCount, supply, treasuryBalance,
    head: { number: block.number, timestamp: block.timestamp },
    pool: { redeemFeeBps, mintLimit, redeemLimit, mintAvailable, redeemAvailable, reserves },
    tank: { balance: tankBalance, limits, left: { total: left[0], free: left[1] } },
    oracle: { rate: oracle[0], rateUpdatedAt: oracle[1], markupBps: oracle[2], prices: prices.map(([price, free]) => ({ price, free })) },
    policy: { minInterval, tiers }, results: { epoch: results[0], threshold: results[1], challengePeriod: results[2] },
    overheads: { base: overheads[0], paid: overheads[1], session: overheads[2] },
    paused: Object.fromEntries(PAUSABLE.map((n, i) => [n, paused[i]])),
  };
}

/** Map roleId -> { delay, since, active, pendingDelay, effect } of one account, only roles it holds. */
export async function loadRoles(read, account, now) {
  const ids = Object.values(ROLE);
  const list = await Promise.all(ids.map((id) => read('PetAccessManager', 'getAccess', [BigInt(id), account])));
  const held = new Map();
  ids.forEach((id, i) => {
    const [since, delay, pendingDelay, effect] = list[i];
    if (since !== 0) held.set(id, { since: BigInt(since), active: BigInt(since) <= now, delay: BigInt(delay), pendingDelay: BigInt(pendingDelay), effect: BigInt(effect) });
  });
  return held;
}
