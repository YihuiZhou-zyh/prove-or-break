import { PublicError } from './errors.js';
import { RateLimiter } from './ratelimit.js';
import { DuplicateNonceError, FreeLimitError } from './store.js';
import { parseId, parseQuote, parseRelay, toRow } from './validate.js';
import { max } from './engine.js';
import { recoverSigner } from './gateway.js';

export function createService({ store, engine, gateway, chain, config, log, now = Date.now }) {
  const userLimiter = new RateLimiter(config.userLimit);
  let health = null;

  const nonceInUse = () => new PublicError(409, 'nonce_in_use', 'Another intent with this nonce is already being processed.');
  const unavailable = (e) => {
    if (e instanceof PublicError) return e;
    log.warn('chain_unavailable', { error: e });
    return new PublicError(503, 'chain_unavailable', 'The chain cannot be reached right now. Try again.');
  };
  const bid = (fees) => (fees.baseFee * 5n) / 4n + config.priorityFee;

  function view(row) {
    const txs = store.txsForDigest(row.digest);
    const mined = txs.find((t) => t.block_hash);
    return {
      id: row.digest, type: row.type, user: row.user, nonce: row.nonce, state: row.state, reason: row.reason,
      txHash: (mined ?? txs.at(-1))?.hash ?? null,
      blockNumber: mined?.block_number ?? null,
      success: mined && mined.kind === 'action' ? mined.success === 1 : null,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  /** Input for the free limits. A use without an IP is counted for the hour but has no cap of its own. */
  const freeUse = ({ head, ip, tier, costWei, dailyFreeBudget }) => ({
    at: Number(head.timestamp),
    // Nobody can mint VIP accounts, so they only share the hourly limit and keep their on-chain quota.
    ip: Number(tier) === 0 ? ip : null,
    costWei,
    hourlyWei: (dailyFreeBudget * BigInt(config.freeHourlySharePct)) / 100n,
    perIp: config.freePerIpPerDay,
  });

  const freeLimited = (e, paidAvailable) => new PublicError(429, 'free_limit_reached', e.scope === 'ip'
    ? 'The free actions of this network are used up for today.'
    : 'Free actions are busy right now. Try again later.', { scope: e.scope, retryAfter: e.retryAfter, paidAvailable });

  /** null when a sponsored call would be accepted now, else why not. */
  function limitOn(use) {
    try {
      store.checkFreeLimit(use);
      return null;
    } catch (e) {
      if (!(e instanceof FreeLimitError)) throw e;
      return { scope: e.scope, retryAfter: e.retryAfter };
    }
  }

  return {
    /**
     * `free` and `paid` are separate offers, either of which may be null. maxFee is what to sign:
     * zero always means free, and the contract never charges for it.
     */
    async quote(body, { ip }) {
      const q = parseQuote(body);
      try {
        const [fees, head, dailyFreeBudget] = await Promise.all([chain.fees(), chain.head(), gateway.dailyFreeBudget()]);
        const { free, paid, cost, ...r } = await gateway.quote({ ...q, gasPrice: bid(fees) });
        const use = { ...freeUse({ head, ip, tier: r.tier, costWei: cost, dailyFreeBudget }), enforce: q.type !== 'Claim' };
        return { body: {
          ...r,
          free: free && { maxFee: 0n, limited: limitOn(use) },
          paid: paid && {
            fee: paid.fee,
            redeemFee: paid.redeemFee,
            // Head room for gas that moves before the block. Never zero, which would mean free.
            maxFee: max((paid.fee * 120n + 99n) / 100n, 1n) + paid.redeemFee,
            limited: paid.sponsored ? limitOn(use) : null,
          },
          pending: Boolean(store.openIntentFor(q.user, r.nonce)),
          chainId: config.chainId,
          verifier: gateway.addresses.verifier,
          gateway: gateway.addresses.gateway,
          maxDeadlineSec: config.maxDeadlineSec,
        } };
      } catch (e) {
        throw unavailable(e);
      }
    },

    async relay(body, { ip }) {
      const { type, message, signature, permit, proof } = parseRelay(body);
      const digest = gateway.digest(type, message);

      // The same signed intent always maps to the same record, whatever state it reached.
      const known = store.getIntent(digest);
      if (known) return { status: 200, body: view(known) };

      const signer = await recoverSigner(digest, signature);
      if (store.openIntentFor(message.user, message.nonce)) throw nonceInUse();

      try {
        const head = await chain.head();
        if (message.deadline < head.timestamp + BigInt(config.minDeadlineSec)) {
          throw new PublicError(422, 'expired', 'The deadline has passed or is too close. Sign again.');
        }
        if (message.deadline > head.timestamp + BigInt(config.maxDeadlineSec)) {
          throw new PublicError(422, 'deadline_too_far', `The deadline may be at most ${config.maxDeadlineSec} seconds ahead.`);
        }
        await gateway.authorise(type, message, signer);

        // Only after the signer is known to speak for the user, so nobody can use up another user's limit.
        const tier = Number(await gateway.tierOf(message.user));
        if (tier === 0) {
          const wait = userLimiter.take(message.user);
          if (wait) throw new PublicError(429, 'rate_limited', 'Too many requests for this account.', { retryAfter: wait });
        }
        // A revert after a clean simulation means the user changed the state underneath us. We paid
        // for it and the tank did not, so it is only tolerated a few times a day, VIP or not.
        if (store.revertsSince(message.user, now() - 86_400_000) >= config.maxRevertsPerDay) {
          throw new PublicError(429, 'too_many_reverts', 'Too many failed transactions for this account today.');
        }
        if (store.countByState('received') >= config.maxQueued) {
          throw new PublicError(503, 'busy', 'The relayer is busy. Try again shortly.');
        }
        const fees = await chain.fees();
        const cap = await gateway.gasPriceCap();
        const gasPrice = [bid(fees), cap, config.maxGasPrice].reduce((a, b) => (a < b ? a : b));
        if (fees.baseFee + config.priorityFee > gasPrice) {
          throw new PublicError(503, 'gas_price_too_high', 'Gas is too expensive right now. Try again later.');
        }
        const row = toRow({ type, message, signature, permit, proof });
        const plan = await gateway.prepare(row, { gasPrice, reservedWei: engine.reservedWei(), minTtl: config.minDeadlineSec });

        const free = await gateway.isSponsored(type, message, plan.cost)
          // A prize exists once and needs a valid proof, so it is counted but never held back.
          ? { ...freeUse({ head, ip, tier, costWei: plan.cost, dailyFreeBudget: await gateway.dailyFreeBudget() }), enforce: type !== 'Claim' }
          : null;

        // Synchronous and atomic: of any number of concurrent requests, exactly one inserts.
        store.insertIntent({ digest, type, user: message.user, nonce: message.nonce, deadline: message.deadline, payload: row, free });
      } catch (e) {
        if (e instanceof DuplicateNonceError) throw nonceInUse();
        if (e instanceof FreeLimitError) throw freeLimited(e, message.maxFee === 0n);
        throw unavailable(e);
      }
      engine.kick();
      return { status: 202, body: view(store.getIntent(digest)) };
    },

    async status(id) {
      const row = store.getIntent(parseId(id));
      if (!row) throw new PublicError(404, 'unknown_id', 'No intent with this id.');
      return { body: view(row) };
    },

    /** Cached briefly and shared, so polling it cannot be used to load the RPC node. */
    async health() {
      if (!health || now() - health.at > 2_000) {
        health = { at: now(), value: readHealth() };
        health.value.catch(() => { health = null; });
      }
      return health.value;
    },
  };

  async function readHealth() {
    try {
      const [g, relayerBalance] = await Promise.all([gateway.health(), chain.balance()]);
      const loopFresh = now() - engine.lastOk < Math.max(60_000, config.pollMs * 10);
      const ok = !g.paused && g.rateFresh && g.tankReady && !engine.paused && loopFresh
        && relayerBalance > config.minRelayerBalance;
      return { status: ok ? 200 : 503, body: {
        ok, chainId: config.chainId, ...g, relayerBalance, relayerPaused: engine.paused, loopFresh,
        queued: store.countByState('received'), inFlight: store.countByState('submitted'),
      } };
    } catch (e) {
      throw unavailable(e);
    }
  }
}
