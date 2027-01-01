// The generated ABIs plus lookups shared by the whole panel. Works in the browser and in node:test.
import { decodeFunctionData, encodeFunctionData, getAddress, isAddressEqual, toEventSelector, toFunctionSelector, toFunctionSignature } from 'viem';
import generated from '../generated/contracts.json' with { type: 'json' };

export const { roles: ROLE, abi: ABI, restricted: RESTRICTED, schedulesSlot: SCHEDULES_SLOT } = generated;
export const DELAYED_ROLES = new Set(generated.delayedRoles);
export const CONTRACT_NAMES = Object.keys(ABI);
/** Modules whose permissions come from the manager. PbUSD and MockUSD have no admin functions at all. */
export const MANAGED = CONTRACT_NAMES.filter((n) => n !== 'PetAccessManager' && ABI[n].some((e) => e.type === 'function' && e.name === 'authority'));
export const PAUSABLE = MANAGED.filter((n) => (RESTRICTED[n] ?? []).includes('pause'));

const unique = (type) => {
  const seen = new Map();
  for (const abi of Object.values(ABI)) for (const e of abi) if (e.type === type) seen.set(toFunctionSignature({ ...e, type: 'function', outputs: [], stateMutability: 'view' }), e);
  return [...seen.values()];
};
export const ALL_ERRORS = unique('error');

export const abiFunction = (contract, fn) => {
  const f = ABI[contract]?.find((e) => e.type === 'function' && e.name === fn);
  if (!f) throw new Error(`${contract}.${fn} is not in the ABI`);
  return f;
};
export const selectorOf = (contract, fn) => toFunctionSelector(abiFunction(contract, fn));
export const signatureOf = (contract, fn) => toFunctionSignature(abiFunction(contract, fn));
export const topicOf = (contract, event) => toEventSelector(ABI[contract].find((e) => e.type === 'event' && e.name === event));
export const encode = (contract, fn, args) => encodeFunctionData({ abi: [abiFunction(contract, fn)], functionName: fn, args });

/** Which contract of the network lives at this address, or null. */
export function contractAt(addresses, address) {
  for (const name of CONTRACT_NAMES) if (addresses[name] && isAddressEqual(addresses[name], address)) return name;
  return null;
}

/** { contract, fn, args } for calldata sent to an address of the network; fn is null when it cannot be decoded. */
export function decodeCall(addresses, target, data) {
  const contract = contractAt(addresses, target);
  if (!contract) return { contract: null, fn: null, args: [] };
  try {
    const { functionName, args } = decodeFunctionData({ abi: ABI[contract], data });
    // Extra bytes after the arguments would be invisible in the decoded view.
    if (encode(contract, functionName, args ?? []).toLowerCase() !== data.toLowerCase()) return { contract, fn: null, args: [] };
    return { contract, fn: functionName, args: args ?? [] };
  } catch {
    return { contract, fn: null, args: [] };
  }
}

/** Checks a shipped deployment file. Throws with a readable reason. */
export function parseDeployment(json, chainId) {
  if (json?.chainId !== chainId) throw new Error(`部署文件写的是链 ${json?.chainId}，应为 ${chainId}`);
  const rpc = new URL(json.rpcUrl);
  const local = ['127.0.0.1', 'localhost'].includes(rpc.hostname);
  if (rpc.protocol !== 'https:' && !local) throw new Error('RPC 地址必须是 https');
  if (!Number.isSafeInteger(json.deployBlock) || json.deployBlock < 0) throw new Error('部署文件缺少 deployBlock');
  const contracts = {};
  const seen = new Set();
  for (const name of CONTRACT_NAMES) {
    const a = json.contracts?.[name];
    if (typeof a !== 'string') throw new Error(`部署文件缺少 ${name} 的地址`);
    contracts[name] = getAddress(a);
    if (seen.has(contracts[name])) throw new Error(`部署文件里有重复地址：${contracts[name]}`);
    seen.add(contracts[name]);
  }
  return { chainId, rpcUrl: json.rpcUrl, deployBlock: BigInt(json.deployBlock), contracts };
}
