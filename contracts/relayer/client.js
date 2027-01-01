// Browser client for the relayer. No dependencies and no Node APIs.
//
//   const relayer = createRelayerClient({ url, chainId, verifier, gateway, token });
//   const r = await relayer.submit({ type: 'Action', fields: { user, kind: KINDS.Train, ref }, signer });
//   await relayer.waitFor(r.id);
//
// maxFee decides who pays for an Action or Delegate: 0 means free or not at all, anything else means
// the user pays and keeps the free quota. submit() only signs a fee when called with pay: 'paid'.
//
// `signer` is a viem account (anything with signTypedData), or { provider, address } for an
// EIP-1193 wallet. For an Action it may be a session key; `fields.user` is always the user it acts
// for. Every other intent must be signed by the user's own key.
//
// The chain id and contract addresses come from the page, never from the relayer's answers, so a
// compromised relayer cannot make a user sign for other contracts.
import { KINDS, TYPES, intentTypedData, permitTypedData } from './src/eip712.js';

export { KINDS };

export class RelayerError extends Error {
  constructor(status, error = {}) {
    super(error.message ?? 'The relayer request failed.');
    this.name = 'RelayerError';
    this.status = status;
    this.code = error.code ?? 'unknown';
    this.retryAfter = error.retryAfter;
    this.scope = error.scope;
    this.paidAvailable = error.paidAvailable;
    this.quote = error.quote;
  }
}

const ALWAYS_PAID = ['Transfer', 'Redeem'];

const DOMAIN_FIELDS = [
  { name: 'name', type: 'string' }, { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' },
];

const plain = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));

/** Signs typed data with a viem account or an EIP-1193 provider. */
export async function signTyped(signer, typed) {
  const sig = await requestSignature(signer, typed);
  // Some hardware wallets end a signature with 0 or 1, where the contracts expect 27 or 28.
  return /0[01]$/.test(sig) && sig.length === 132 ? sig.slice(0, -2) + (sig.endsWith('00') ? '1b' : '1c') : sig;
}

async function requestSignature(signer, typed) {
  if (typeof signer?.signTypedData === 'function') return signer.signTypedData(typed);
  if (typeof signer?.provider?.request === 'function' && signer.address) {
    return signer.provider.request({
      method: 'eth_signTypedData_v4',
      params: [signer.address, plain({ ...typed, types: { EIP712Domain: DOMAIN_FIELDS, ...typed.types } })],
    });
  }
  throw new TypeError('signer must be a viem account or { provider, address }');
}

export function createRelayerClient({ url, chainId, verifier, gateway, token, fetch: f = globalThis.fetch.bind(globalThis) }) {
  const base = url.replace(/\/+$/, '');

  async function call(path, body) {
    const res = await f(base + path, body === undefined ? { credentials: 'omit' } : {
      method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' }, body: plain(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok && path !== '/health') throw new RelayerError(res.status, json.error);
    return json;
  }

  const client = {
    /** { type, user, kind?, amount?, sessionKey? }. Amounts come back as decimal strings. */
    quote: (request) => call('/quote', request),
    status: (id) => call(`/status/${id}`),
    health: () => call('/health'),

    buildIntent(type, message) {
      if (!TYPES[type]) throw new TypeError(`unknown intent type ${type}`);
      const missing = TYPES[type].find(({ name }) => message[name] === undefined);
      if (missing) throw new TypeError(`missing field ${missing.name}`);
      return intentTypedData({ type, message, chainId, verifier });
    },

    /** Lets the gateway take up to `value` pbUSD. `nonce` is PbUSD.nonces(owner), not the intent nonce. */
    async signPermit({ signer, owner, value, nonce, deadline }) {
      const message = { owner, spender: gateway, value, nonce, deadline };
      const signature = await signTyped(signer, permitTypedData({ message, chainId, token }));
      return { value: String(value), deadline: String(deadline), signature };
    },

    /** Signs a complete intent and returns the body for POST /relay. */
    async sign({ type, message, signer, permit, proof }) {
      const typed = client.buildIntent(type, message);
      const signature = await signTyped(signer, typed);
      const intent = Object.fromEntries(TYPES[type].map(({ name, type: t }) =>
        [name, t.startsWith('uint') ? BigInt(message[name]).toString() : message[name]]));
      return { type, intent, signature, ...(permit && { permit }), ...(proof && { proof }) };
    },

    /** Safe to repeat with the same body: the relayer recognises an intent it has already seen. */
    relay: (signed) => call('/relay', signed),

    /**
     * Quote, sign and send. `pay` is 'free' or 'paid'. Actions, delegations and claims default to
     * 'free', and this never falls back to paying: when free is not possible it throws
     * 'free_not_available' or 'free_limit_reached' with `paidAvailable` and the `quote`, and the
     * caller may ask the user and call again with pay: 'paid'. Transfers and redemptions are always
     * paid. `maxFee` is the most the user accepts to pay; `confirm(offer, quote)` may return false.
     */
    async submit({ type, fields, signer, permit, proof, pay = ALWAYS_PAID.includes(type) ? 'paid' : 'free', maxFee, deadline, ttlSec = 600, confirm }) {
      if (pay !== 'free' && pay !== 'paid') throw new TypeError("pay must be 'free' or 'paid'");
      const sessionKey = type === 'Action' && signer.address?.toLowerCase() !== fields.user.toLowerCase() ? signer.address : undefined;
      const quote = await client.quote({
        type, user: fields.user,
        ...(type === 'Action' && { kind: String(fields.kind) }),
        ...(type === 'Redeem' && { amount: String(fields.amount) }),
        ...(sessionKey && { sessionKey }),
      });
      const fail = (code, message, extra) => new RelayerError(0, { code, message, quote, ...extra });
      if (quote.pending) throw fail('previous_pending', 'The last request is still being processed.');
      const offer = quote[pay];
      const paidAvailable = Boolean(quote.paid && !quote.paid.limited);
      if (!offer) throw fail(`${pay}_not_available`, `This cannot be done ${pay === 'free' ? 'for free' : 'as a paid action'} right now.`, { paidAvailable });
      // No point in asking for a signature the relayer is going to refuse.
      if (offer.limited) throw fail('free_limit_reached', 'No free actions are left right now.', { paidAvailable, ...offer.limited });
      const signedMax = pay === 'free' ? 0n : BigInt(offer.maxFee);
      // A zero here would silently turn a paid action into a free one.
      if (pay === 'paid' && signedMax === 0n) throw fail('bad_quote', 'The relayer sent an invalid quote.');
      if (maxFee !== undefined && signedMax > BigInt(maxFee)) throw fail('fee_above_limit', 'The quoted fee is above your limit.');
      if (confirm && !(await confirm(offer, quote))) throw fail('declined', 'Declined.');
      // From the device clock, so the relayer cannot stretch how long a signature stays valid.
      deadline ??= Math.floor(Date.now() / 1000) + Math.min(ttlSec, quote.maxDeadlineSec - 30);
      const message = { ...fields, nonce: BigInt(quote.nonce), deadline: BigInt(deadline) };
      if (type !== 'Claim') message.maxFee = signedMax;
      const signed = await client.sign({ type, message, signer, permit, proof });
      // Two actions of one user need two blocks. Sending the same signed intent again is harmless.
      for (let attempt = 0; ; attempt++) {
        try {
          return await client.relay(signed);
        } catch (e) {
          if (e.code !== 'too_frequent' || attempt >= 10) throw e;
          await new Promise((r) => setTimeout(r, 1_000 * (e.retryAfter ?? 1) + 500 * attempt));
        }
      }
    },

    /** Resolves once the intent is settled ('final', 'failed' or 'replaced'), or mined if `until` says so. */
    async waitFor(id, { until = 'final', timeoutMs = 180_000, intervalMs = 2_000 } = {}) {
      const end = Date.now() + timeoutMs;
      for (;;) {
        const s = await client.status(id);
        if (['final', 'failed', 'replaced'].includes(s.state) || (until === 'mined' && s.state === 'mined')) return s;
        if (Date.now() > end) throw new RelayerError(0, { code: 'timeout', message: 'Still waiting for the chain.' });
        await new Promise((r) => setTimeout(r, intervalMs));
      }
    },
  };
  return client;
}
