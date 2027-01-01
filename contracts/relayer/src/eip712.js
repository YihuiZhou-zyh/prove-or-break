// Plain data shared by the server and the browser client. No imports, so it runs anywhere.

const u = (name) => ({ name, type: 'uint256' });
const a = (name) => ({ name, type: 'address' });

/** Exactly the type strings in contracts/ABI.md, in struct order. */
export const TYPES = {
  Action: [a('user'), { name: 'kind', type: 'uint8' }, { name: 'ref', type: 'bytes32' }, u('maxFee'), u('nonce'), u('deadline')],
  Transfer: [a('user'), a('to'), u('amount'), u('maxFee'), u('nonce'), u('deadline')],
  Redeem: [a('user'), a('to'), u('amount'), u('maxFee'), u('nonce'), u('deadline')],
  Claim: [a('user'), a('to'), u('round'), u('amount'), u('nonce'), u('deadline')],
  Delegate: [a('user'), a('key'), u('kinds'), u('spendLimit'), u('expiry'), u('maxFee'), u('nonce'), u('deadline')],
};

export const PERMIT_TYPE = [a('owner'), a('spender'), u('value'), u('nonce'), u('deadline')];

export const KINDS = { Hatch: 0, Train: 1, Enter: 2, EnergyRefill: 3 };

/** Operation number used by FeeOracle and the Settled event. */
export function opOf(type, message) {
  return type === 'Action' ? Number(message.kind) : { Transfer: 4, Redeem: 5, Delegate: 6, Claim: 7 }[type];
}

export function intentTypedData({ type, message, chainId, verifier }) {
  return {
    domain: { name: 'ProveOrBreak', version: '1', chainId, verifyingContract: verifier },
    types: { [type]: TYPES[type] },
    primaryType: type,
    message,
  };
}

export function permitTypedData({ message, chainId, token }) {
  return {
    domain: { name: 'Prove or Break USD', version: '1', chainId, verifyingContract: token },
    types: { Permit: PERMIT_TYPE },
    primaryType: 'Permit',
    message,
  };
}
