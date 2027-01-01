// Scheduled operations, rebuilt from the manager's events and its live schedule. Pure functions.
import { decodeFunctionData } from 'viem';
import { ABI, ROLE } from './contracts.js';

export const EXPIRATION = 7n * 86400n;

/**
 * logs: decoded PetAccessManager events in chain order. live: Map operationId -> { when, nonce } read from the contract.
 * An operation id can be used again after it ran, so every (id, nonce) pair is its own entry.
 */
export function buildQueue(logs, live, now, expiration = EXPIRATION) {
  const closed = new Map();
  for (const l of logs) {
    if (l.eventName === 'OperationExecuted') closed.set(`${l.args.operationId}:${l.args.nonce}`, { status: 'executed', log: l });
    if (l.eventName === 'OperationCanceled') closed.set(`${l.args.operationId}:${l.args.nonce}`, { status: 'canceled', log: l });
  }
  return logs.filter((l) => l.eventName === 'OperationScheduled').map((l) => {
    const { operationId, nonce, schedule, caller, target, data } = l.args;
    const when = BigInt(schedule);
    const entry = { id: operationId, nonce: Number(nonce), when, expires: when + expiration, caller, target, data, log: l };
    const end = closed.get(`${operationId}:${nonce}`);
    if (end) return { ...entry, status: end.status, closedBy: end.log };
    const onChain = live.get(operationId);
    // The contract is the authority: if it has moved on, the events we hold are behind.
    if (onChain && onChain.nonce !== entry.nonce) return { ...entry, status: 'superseded' };
    if (now >= entry.expires) return { ...entry, status: 'expired' };
    if (onChain && onChain.when === 0n) return { ...entry, status: 'gone' };
    return { ...entry, status: now >= when ? 'ready' : 'waiting' };
  }).reverse();
}
export const isOpen = (e) => e.status === 'waiting' || e.status === 'ready';
export const STATUS_TEXT = { waiting: '等待中', ready: '可以执行', executed: '已执行', canceled: '已取消', expired: '已过期', superseded: '已被新的排队取代', gone: '已结束' };

const sameAddress = (a, b) => Boolean(a && b) && a.toLowerCase() === b.toLowerCase();

/** AccessManager only lets the account that scheduled an operation run it. */
export const canExecute = (e, account) => e.status === 'ready' && sameAddress(e.caller, account);

/** Mirrors PetAccessManager.cancel, including the rule that a guardian cannot block its own removal. */
export function canCancel(e, account, roles) {
  if (!isOpen(e) || !account) return false;
  if (sameAddress(e.caller, account) || roles.has(ROLE.ADMIN)) return true;
  if (!roles.has(ROLE.GUARDIAN)) return false;
  try {
    const { functionName, args } = decodeFunctionData({ abi: ABI.PetAccessManager, data: e.data });
    return !(functionName === 'revokeRole' && Number(args[0]) === ROLE.GUARDIAN);
  } catch { return true; }
}
