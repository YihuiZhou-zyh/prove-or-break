// Who may do what, and when: the same rules AccessManager applies, read live from it.
import { ROLE } from './contracts.js';

const M = 'PetAccessManager';
const TARGET_FUNCTIONS = ['updateAuthority', 'setTargetClosed', 'setTargetFunctionRole'];
const ROLE_FUNCTIONS = ['grantRole', 'revokeRole'];
const ADMIN_FUNCTIONS = ['labelRole', 'setRoleAdmin', 'setRoleGuardian', 'setGrantDelay', 'setTargetAdminDelay'];

/**
 * read(contract, fn, args) reads the chain. call: { contract, fn, values, address, selector, open }.
 * -> { open } | { roleId, member, delay }   (delay in seconds, bigint)
 */
export async function accessFor(read, account, call) {
  if (call.open) return { open: true, roleId: null, member: true, delay: 0n };
  if (call.contract !== M) {
    const roleId = Number(await read(M, 'getTargetFunctionRole', [call.address, call.selector]));
    const [[immediate, delay], closed, [member]] = await Promise.all([
      read(M, 'canCall', [account, call.address, call.selector]),
      read(M, 'isTargetClosed', [call.address]),
      read(M, 'hasRole', [BigInt(roleId), account]),
    ]);
    return { open: false, roleId, member, closed, allowed: immediate || delay > 0, delay: BigInt(delay) };
  }
  let roleId = ROLE.ADMIN;
  let extra = 0n;
  if (ROLE_FUNCTIONS.includes(call.fn)) roleId = Number(await read(M, 'getRoleAdmin', [BigInt(call.values.roleId)]));
  else if (TARGET_FUNCTIONS.includes(call.fn)) extra = BigInt(await read(M, 'getTargetAdminDelay', [call.values.target]));
  else if (!ADMIN_FUNCTIONS.includes(call.fn)) throw new Error(`unknown manager function ${call.fn}`);
  const [member, own] = await read(M, 'hasRole', [BigInt(roleId), account]);
  const delay = BigInt(own) > extra ? BigInt(own) : extra;
  return { open: false, roleId, member, closed: false, allowed: member, delay: member ? delay : 0n };
}

/** For showing or hiding controls only. The chain decides. roles: Map roleId -> delay; fnRoles: live function table. */
export function mayUse(action, roles, fnRoles) {
  if (action.open) return true;
  if (action.contract === M) return roles.has(ROLE.ADMIN);
  const roleId = fnRoles?.[action.contract]?.[action.fn];
  return roleId !== undefined && roles.has(roleId);
}
export const requiredRole = (action, fnRoles) => (action.open ? null : action.contract === M ? ROLE.ADMIN : fnRoles?.[action.contract]?.[action.fn] ?? null);
