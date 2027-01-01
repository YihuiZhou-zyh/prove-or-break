// Turns a validated intent into a transaction that is known to succeed, or refuses it. Every rule
// is read from the contracts; nothing about fees, tiers or quotas is computed here.
import { decodeErrorResult, encodeFunctionData, getAddress, hashDomain, hashTypedData, recoverAddress } from 'viem';
import { errorsAbi, feeOracleAbi, gatewayAbi, policyAbi, registryAbi, reserveAbi, tankAbi, verifierAbi } from './abi.js';
import { intentTypedData, opOf } from './eip712.js';
import { PublicError } from './errors.js';
import { fromRow } from './validate.js';

// secp256k1 half order: a signature with a larger s is the malleable twin and the chain rejects it.
const HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
const NO_PERMIT = { value: 0n, deadline: 0n, v: 0, r: `0x${'0'.repeat(64)}`, s: `0x${'0'.repeat(64)}` };

// What a contract error means to the caller: [HTTP status, code, message].
const REVERTS = {
  AccountBlocked: [403, 'account_blocked', 'This account is blocked.'],
  EnforcedPause: [503, 'paused', 'This function is paused.'],
  OrdinaryActionsPaused: [503, 'paused', 'Actions are paused.'],
  IntentExpired: [422, 'expired', 'The deadline has passed. Sign again.'],
  InvalidNonce: [409, 'nonce_mismatch', 'The nonce is not the current one. Get a new quote and sign again.'],
  InvalidSigner: [401, 'invalid_signature', 'The signature does not match the intent.'],
  ECDSAInvalidSignature: [401, 'invalid_signature', 'The signature does not match the intent.'],
  ECDSAInvalidSignatureS: [401, 'invalid_signature', 'The signature does not match the intent.'],
  SessionNotActive: [403, 'session_not_active', 'The session key is unknown, expired or revoked.'],
  SessionKindNotAllowed: [403, 'session_kind_not_allowed', 'The session key may not do this kind of action.'],
  SessionLimitExceeded: [403, 'session_limit_exceeded', 'The session key has spent its limit.'],
  BadSession: [422, 'bad_session', 'The session settings are not valid.'],
  FreeActionUnavailable: [409, 'free_not_available', 'This cannot be done for free. Ask for a quote to pay instead.', { paidAvailable: true }],
  FeeAboveMax: [422, 'fee_above_max', 'The fee is higher than the signed maximum. Get a new quote.'],
  InsufficientAllowance: [422, 'insufficient_allowance', 'The pbUSD allowance is too low. Include a permit.'],
  ERC20InsufficientAllowance: [422, 'insufficient_allowance', 'The pbUSD allowance is too low. Include a permit.'],
  ERC20InsufficientBalance: [422, 'insufficient_balance', 'The pbUSD balance is too low.'],
  DailyActionLimit: [429, 'daily_action_limit', 'The daily number of actions is used up.'],
  TooFrequent: [429, 'too_frequent', 'Too soon after the last action. Send the same intent again shortly.', { retryAfter: 1 }],
  RateStale: [503, 'rate_stale', 'Prices are being updated. Try again later.'],
  DailyBudgetExceeded: [503, 'tank_budget_exhausted', 'The gas budget for today is used up.'],
  FreeBudgetExceeded: [503, 'tank_budget_exhausted', 'The gas budget for today is used up.'],
  RollingLimitExceeded: [503, 'redeem_limit_reached', 'The redemption limit is reached. Try again later.'],
  RedeemTooSmall: [422, 'amount_too_small', 'The amount is too small to redeem.'],
  ZeroAmount: [422, 'amount_too_small', 'The amount must be above zero.'],
  ReservedAddress: [422, 'invalid_recipient', 'This address cannot receive funds.'],
  ZeroAddress: [422, 'invalid_recipient', 'This address cannot receive funds.'],
  AlreadyClaimed: [409, 'already_claimed', 'This prize was already claimed and is in the account.'],
  InvalidProof: [422, 'invalid_proof', 'The prize proof is not valid.'],
  ResultNotFinal: [409, 'result_not_final', 'The result of this round is not final yet.'],
  NotAuthorisedSubmitter: [503, 'relayer_not_registered', 'The relayer is not available.'],
  NotRelayer: [503, 'relayer_not_registered', 'The relayer is not available.'],
};

export function revertToPublicError(data) {
  let name = null;
  try {
    name = decodeErrorResult({ abi: errorsAbi, data }).errorName;
  } catch { /* unknown selector or empty data */ }
  const [status, code, message, extra] = REVERTS[name] ?? [422, 'simulation_failed', 'The chain would reject this intent.'];
  const e = new PublicError(status, code, message, extra);
  e.revert = name;
  return e;
}

/** Revert data from an RPC error, '0x' for a revert without data, null when it was not a revert. */
export function revertData(error) {
  let reverted = false;
  for (let e = error, i = 0; e && i < 12; e = e.cause, i++) {
    const data = typeof e.data === 'object' ? e.data?.data : e.data;
    if (typeof data === 'string' && /^0x([0-9a-f]{2}){4,}$/i.test(data)) return data;
    if (e.code === 3 || /\brevert(ed)?\b/i.test(`${e.details ?? ''} ${e.shortMessage ?? e.message ?? ''}`)) reverted = true;
  }
  return reverted ? '0x' : null;
}

/** Recovers the signer, or refuses a malleable or malformed signature. */
export async function recoverSigner(digest, signature) {
  const { s, v } = split(signature);
  try {
    if (BigInt(s) > HALF_N || (v !== 27 && v !== 28)) throw new Error();
    return await recoverAddress({ hash: digest, signature });
  } catch {
    throw revertToPublicErrorNamed('InvalidSigner');
  }
}

const split = (sig) => ({ r: sig.slice(0, 66), s: `0x${sig.slice(66, 130)}`, v: parseInt(sig.slice(130, 132), 16) });

function revertToPublicErrorNamed(name) {
  const [status, code, message, extra] = REVERTS[name];
  return new PublicError(status, code, message, extra);
}

// Gas per operation as the gateway bills it, overheads included, measured against the real contracts
// plus room for a permit and a first-time user. Only prices a quote, before there is a signature to
// simulate; the chain charges what it measures. The integration test checks these are not too low.
export const QUOTE_GAS = { 0: 340_000n, 1: 340_000n, 2: 340_000n, 3: 340_000n, 4: 230_000n, 5: 300_000n, 6: 340_000n, 7: 250_000n };

/** The gateway names its own modules, so one configured address is enough and they cannot disagree. */
export async function loadAddresses(client, gateway) {
  const code = await client.getCode({ address: gateway });
  if (!code || code === '0x') throw new Error('there is no contract at GATEWAY_ADDRESS');
  const names = ['verifier', 'policy', 'feeOracle', 'tank', 'delegations', 'pool'];
  const found = await Promise.all(names.map((functionName) => client.readContract({ address: gateway, abi: gatewayAbi, functionName })));
  return { gateway, ...Object.fromEntries(names.map((n, i) => [n, found[i]])) };
}

export function createGateway({ chain, addresses, chainId, relayer, config }) {
  const { client } = chain;
  // 'latest' is spelled out everywhere: without it some nodes answer from their pending state, where
  // our own unmined transactions have already used the nonce.
  const read = (address, abi, functionName, args = []) => client.readContract({ address, abi, functionName, args, blockTag: 'latest' });
  const on = {
    gateway: (f, ...args) => read(addresses.gateway, gatewayAbi, f, args),
    verifier: (f, ...args) => read(addresses.verifier, verifierAbi, f, args),
    policy: (f, ...args) => read(addresses.policy, policyAbi, f, args),
    oracle: (f, ...args) => read(addresses.feeOracle, feeOracleAbi, f, args),
    tank: (f, ...args) => read(addresses.tank, tankAbi, f, args),
    registry: (f, ...args) => read(addresses.delegations, registryAbi, f, args),
    reserve: (f, ...args) => read(addresses.pool, reserveAbi, f, args),
  };

  const typed = (type, message) => intentTypedData({ type, message, chainId, verifier: addresses.verifier });

  async function simulate(params) {
    try {
      const gas = BigInt(await client.request({ method: 'eth_estimateGas', params: [params, 'latest'] }));
      // Head room for storage that turns cold or for a day that rolls over before the block.
      const limit = (gas * 125n) / 100n + 20_000n;
      await client.request({ method: 'eth_call', params: [{ ...params, gas: hexOf(limit) }, 'latest'] });
      return { gas, limit };
    } catch (e) {
      const data = revertData(e);
      if (data === null) throw e;
      throw revertToPublicError(data);
    }
  }

  async function oracleQuote(...args) {
    try {
      const [fee, subsidised] = await on.oracle('quote', ...args);
      return { fee, subsidised };
    } catch (e) {
      const data = revertData(e);
      if (data === null) throw e;
      throw revertToPublicError(data);
    }
  }

  async function discountOf(tier) {
    return BigInt((await on.policy('tierConfig', tier)).discountBps);
  }

  async function requireNotBlocked(...accounts) {
    const unique = [...new Set(accounts.filter(Boolean))];
    const hits = await Promise.all(unique.map((a) => on.policy('isBlacklisted', a)));
    if (hits.some(Boolean)) throw revertToPublicErrorNamed('AccountBlocked');
  }

  // Revoking a session key (kinds = 0) has to work even when that key is blacklisted.
  const counterparties = (m) => [m.user, m.to, m.kinds === 0n ? null : m.key];

  // Only actions and delegations are metered by AccountPolicy: the daily free quota and the VIP
  // discount do not apply to transfers and redemptions.
  const metered = (type) => type === 'Action' || type === 'Delegate';

  return {
    addresses,
    digest: (type, message) => hashTypedData(typed(type, message)),
    nonceOf: (user) => on.verifier('nonces', user),
    tierOf: (user) => on.policy('tierOf', user),
    requireNotBlocked,
    gasPriceCap: async () => (await on.tank('limits')).maxGasPrice,

    /** Refuses to start against the wrong contracts: a wrong domain would make every digest wrong. */
    async verifySetup() {
      const { domain } = typed('Action', {});
      const types = { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }] };
      if (hashDomain({ domain, types }) !== (await on.verifier('domainSeparator'))) {
        throw new Error('the IntentVerifier uses a different EIP-712 domain; refusing to start');
      }
    },

    /** Checks that `signer` may sign this intent. Cheap reads only; the simulation has the last word. */
    async authorise(type, message, signer) {
      const own = getAddress(signer) === message.user;
      if (!own && type !== 'Action') throw revertToPublicErrorNamed('InvalidSigner');
      await requireNotBlocked(...counterparties(message), signer);
      if (own) return;
      const [session, head] = await Promise.all([on.registry('session', message.user, signer), chain.head()]);
      // A tampered Action recovers to a random address, so it ends here too.
      if (session.expiry < head.timestamp) throw revertToPublicErrorNamed('SessionNotActive');
      if (!(session.kinds & (1 << message.kind))) throw revertToPublicErrorNamed('SessionKindNotAllowed');
    },

    async prepare(row, { gasPrice, reservedWei, minTtl = config.sendMarginSec }) {
      const { type, message, signature, permit, proof } = fromRow(row);
      const [head, nonce, limits, [total, free], tankBalance] = await Promise.all([
        chain.head(), on.verifier('nonces', message.user), on.tank('limits'), on.tank('budgetLeft'),
        client.getBalance({ address: addresses.tank }), requireNotBlocked(...counterparties(message)),
      ]);
      if (message.deadline < head.timestamp + BigInt(minTtl)) throw revertToPublicErrorNamed('IntentExpired');
      if (message.nonce !== nonce) throw revertToPublicErrorNamed('InvalidNonce');

      const p = permit ? { value: permit.value, deadline: permit.deadline, ...split(permit.signature) } : NO_PERMIT;
      const data = encodeFunctionData({
        abi: gatewayAbi, functionName: `execute${type}`,
        args: type === 'Claim' ? [message, proof, signature, p] : [message, signature, p],
      });
      const { gas, limit } = await simulate({ from: relayer, to: addresses.gateway, data, gasPrice: hexOf(gasPrice) });

      // The simulation cannot see transactions that are still pending, so their cost is set aside.
      const cost = gas * gasPrice;
      if (gasPrice > limits.maxGasPrice || cost > limits.maxPerTx) {
        throw new PublicError(503, 'unprofitable', 'Gas is too expensive right now. Try again later.');
      }
      if (min(total, tankBalance) < reservedWei + cost) throw revertToPublicErrorNamed('DailyBudgetExceeded');
      if (type === 'Claim') {
        if (free < reservedWei + cost) throw revertToPublicErrorNamed('FreeBudgetExceeded');
      } else if (reservedWei > 0n && free < reservedWei + limits.maxPerTx && metered(type)) {
        // Pending transactions may use up the sponsored budget first. Then a free call reverts, and
        // a VIP discount no longer goes below the gas cost. Only go on if this one survives that.
        if (message.maxFee === 0n) throw revertToPublicErrorNamed('FreeBudgetExceeded');
        const discount = await discountOf(await on.policy('tierOf', message.user));
        const { fee } = await oracleQuote(opOf(type, message), cost, discount, false);
        if (message.maxFee < fee) throw revertToPublicErrorNamed('FreeBudgetExceeded');
      }
      return { to: addresses.gateway, data, gas: limit, cost };
    },

    /**
     * The ways this call can be made right now: `free` (signed with maxFee 0), `paid`, or both.
     * `sponsored` says whether the tank's free budget pays for that way.
     */
    async quote({ type, user, message, sessionKey, gasPrice }) {
      await requireNotBlocked(user, sessionKey);
      const op = opOf(type, message);
      const [nonce, tier, [actionsLeft, freeLeft], limits, canSubsidise] = await Promise.all([
        on.verifier('nonces', user), on.policy('tierOf', user), on.policy('remainingToday', user),
        on.tank('limits'), on.tank('canSubsidise'),
      ]);
      const cost = QUOTE_GAS[op] * min(gasPrice, limits.maxGasPrice);
      const out = { type, nonce, tier, discountBps: metered(type) ? await discountOf(tier) : 0n, actionsLeft, freeLeft, cost, free: null, paid: null };
      if (type === 'Claim') return { ...out, free: { sponsored: true } };
      if (metered(type) && freeLeft > 0n && canSubsidise && (await on.oracle('priceOf', op))[1]) out.free = { sponsored: true };
      try {
        const { fee, subsidised } = await oracleQuote(op, cost, out.discountBps, out.discountBps !== 0n && canSubsidise);
        out.paid = { fee, sponsored: subsidised, redeemFee: type === 'Redeem' ? await on.reserve('redeemFee', message.amount) : 0n };
      } catch (e) {
        // A stale rate stops paid calls only.
        if (!(e instanceof PublicError) || !out.free) throw e;
      }
      return out;
    },

    /** Will the tank's free budget pay for this signed and simulated intent? */
    async isSponsored(type, message, cost) {
      if (type === 'Claim') return true;
      if (!metered(type)) return false;
      if (message.maxFee === 0n) return true;
      const [tier, canSubsidise] = await Promise.all([on.policy('tierOf', message.user), on.tank('canSubsidise')]);
      const discount = await discountOf(tier);
      return discount !== 0n && (await oracleQuote(opOf(type, message), cost, discount, canSubsidise)).subsidised;
    },

    dailyFreeBudget: async () => (await on.tank('limits')).dailyFreeBudget,

    async health() {
      const [tankBalance, limits, [total, free], rateUpdatedAt, paused, policyPaused, tankPaused, rateFresh] = await Promise.all([
        client.getBalance({ address: addresses.tank }), on.tank('limits'), on.tank('budgetLeft'), on.oracle('rateUpdatedAt'),
        on.gateway('paused'), on.policy('paused'), on.tank('paused'),
        // A cost above zero, because the oracle only looks at the rate when there is gas to pay for.
        oracleQuote(0, 1n, 0n, false).then(() => true, (e) => {
          if (e.revert === 'RateStale') return false;
          throw e;
        }),
      ]);
      // Enough for one more transaction at the tank's own ceiling.
      const tankReady = min(tankBalance, total) >= limits.maxPerTx;
      return { tankReady, tankBalance, budgetLeft: total, freeBudgetLeft: free, rateUpdatedAt, rateFresh, paused: paused || tankPaused, actionsPaused: policyPaused };
    },
  };
}

const hexOf = (n) => `0x${n.toString(16)}`;
const min = (a, b) => (a < b ? a : b);
