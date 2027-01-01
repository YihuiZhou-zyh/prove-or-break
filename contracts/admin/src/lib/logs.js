// Admin events, scanned from the deployment block in small ranges. The public RPC refuses ranges of 1000 blocks or more.
import { decodeEventLog } from 'viem';
import { ABI, CONTRACT_NAMES, contractAt, topicOf } from './contracts.js';

export const RANGE = 900n;
const SETTLED = 20n; // blocks that may still be reorganised are scanned again
/** What the panel follows. High-volume user events (Transfer, Settled, Reimbursed, ...) are left out on purpose. */
export const WATCHED = {
  PetAccessManager: ['RoleGranted', 'RoleRevoked', 'RoleLabel', 'RoleAdminChanged', 'RoleGrantDelayChanged', 'TargetClosed', 'TargetFunctionRoleUpdated',
    'TargetAdminDelayUpdated', 'OperationScheduled', 'OperationExecuted', 'OperationCanceled'],
  ReservePool: ['ParameterChanged', 'Paused', 'Unpaused', 'AuthorityUpdated'],
  Treasury: ['Withdrawn'],
  AccountPolicy: ['Blacklisted', 'Unblacklisted', 'Protected', 'VipSet', 'TierSet'],
  FeeOracle: ['RateUpdated', 'PriceSet'],
  GasTank: ['Funded', 'LimitsSet'],
  ResultOracle: ['ValidatorsSet', 'ResultSubmitted', 'ResultVetoed'],
  PrizePool: ['PrizeFunded'],
};
export const TOPICS = [...new Set(Object.entries(WATCHED).flatMap(([c, names]) => names.map((n) => topicOf(c, n))))];

export function ranges(from, to, size = RANGE) {
  const out = [];
  for (let a = from; a <= to; a += size) out.push([a, a + size - 1n < to ? a + size - 1n : to]);
  return out;
}

export function decodeLog(addresses, raw) {
  const contract = contractAt(addresses, raw.address);
  if (!contract) return null;
  try {
    const { eventName, args } = decodeEventLog({ abi: ABI[contract], topics: raw.topics, data: raw.data });
    return { contract, eventName, args, block: BigInt(raw.blockNumber), index: Number(raw.logIndex), tx: raw.transactionHash };
  } catch { return null; }
}

/** Keeps every watched event since deployment. `store` (localStorage-like) remembers settled blocks between visits. */
export function createLogBook(chain, { store = null, onProgress = () => {}, parallel = 4 } = {}) {
  const { client, contracts, deployment } = chain;
  const addresses = CONTRACT_NAMES.filter((n) => WATCHED[n]).map((n) => contracts[n]);
  let settled = [];
  let next = deployment.deployBlock;
  let key = null;

  const fetchRange = async ([a, b]) => {
    const logs = await client.request({ method: 'eth_getLogs', params: [{ address: addresses, topics: [TOPICS], fromBlock: `0x${a.toString(16)}`, toBlock: `0x${b.toString(16)}` }] });
    return logs.map((l) => ({ address: l.address, topics: l.topics, data: l.data, blockNumber: l.blockNumber, logIndex: l.logIndex, transactionHash: l.transactionHash }));
  };
  // The hash of the deployment block ties the cache to this very chain (a restarted local chain reuses addresses).
  const openStore = async () => {
    const block = await client.getBlock({ blockNumber: deployment.deployBlock }).catch(() => null);
    key = `admin-logs-1:${deployment.chainId}:${contracts.PetAccessManager}:${block?.hash ?? 'unknown'}`;
    try {
      const saved = JSON.parse(store?.getItem(key) ?? 'null');
      if (saved && block?.hash) { settled = saved.logs; next = BigInt(saved.next); }
    } catch { /* unreadable cache: scan again */ }
  };

  return {
    /** All decoded events up to `head`, oldest first. */
    async upTo(head) {
      if (!key) await openStore();
      const safe = head > SETTLED ? head - SETTLED : 0n;
      const todo = ranges(next, head);
      const results = new Array(todo.length);
      let i = 0;
      let done = 0;
      const worker = async () => {
        while (i < todo.length) {
          const k = i++;
          results[k] = await fetchRange(todo[k]);
          onProgress(++done / todo.length);
        }
      };
      await Promise.all(Array.from({ length: Math.min(parallel, todo.length) }, worker));
      const fresh = results.flat();
      const all = [...settled, ...fresh];
      if (safe >= next) {
        settled = all.filter((l) => BigInt(l.blockNumber) <= safe);
        next = safe + 1n;
        try { store?.setItem(key, JSON.stringify({ next: String(next), logs: settled })); } catch { /* full or blocked: only slower next time */ }
      }
      return all.map((l) => decodeLog(contracts, l)).filter(Boolean)
        .sort((x, y) => (x.block === y.block ? x.index - y.index : x.block < y.block ? -1 : 1));
    },
  };
}
