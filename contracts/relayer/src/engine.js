// The only code that signs or sends a transaction. One loop, never re-entered, owns the relayer's
// transaction nonce. The rules that keep an intent from being paid for twice:
//   1. A signed transaction is committed to disk before it is broadcast, so after a crash we know
//      every hash that could possibly be on chain.
//   2. An intent is bound to one transaction nonce for life. Fee bumps and cancellations reuse that
//      nonce, so at most one of its transactions can ever be mined.
//   3. Reconciliation always runs before anything new is sent, including on start-up.
//   4. A new nonce is max(highest we ever assigned + 1, chain count). Slots are only settled once
//      their nonce is consumed on chain, so this never leaves a gap and never reuses a nonce.
import { PublicError } from './errors.js';

const CANCEL_GAS = 21_000n;

export class Engine {
  constructor({ store, chain, gateway, account, config, log, now = Date.now }) {
    Object.assign(this, { store, chain, gateway, account, config, log, now });
    this.running = null;
    this.again = false;
    this.stopped = false;
    this.paused = null; // public reason code, shown by /health
    this.lastOk = 0;
  }

  /** Reconciles with the chain once before returning, then keeps polling. */
  async start() {
    await this.tick();
    const loop = async () => {
      if (this.stopped) return;
      await this.tick().catch((e) => this.log.warn('tick_failed', { error: e }));
      if (!this.stopped) this.timer = setTimeout(loop, this.config.pollMs);
    };
    this.timer = setTimeout(loop, this.config.pollMs);
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running?.catch(() => {});
  }

  /** Called after an intent was queued. */
  kick() {
    if (this.stopped) return;
    this.tick().catch((e) => this.log.warn('tick_failed', { error: e }));
  }

  /** Concurrent callers share one run; a call during a run schedules exactly one more. */
  tick() {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.#reconcile();
          await this.#drain();
          this.lastOk = this.now();
        } while (this.again && !this.stopped);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  /** Wei that transactions still in flight could draw from the tank or cost us. */
  reservedWei() {
    return this.store.openSlots()
      .filter((s) => s.state === 'submitted')
      .reduce((sum, s) => sum + BigInt(s.reserved_wei), 0n);
  }

  async #reconcile() {
    const slots = this.store.openSlots();
    if (!slots.length) return;
    const [head, latestNonce] = await Promise.all([this.chain.head(), this.chain.nonce('latest')]);
    for (const slot of slots) await this.#reconcileSlot(slot, head, latestNonce);
  }

  async #reconcileSlot(slot, head, latestNonce) {
    const { store, log, config } = this;
    const txs = store.txsFor(slot.tx_nonce);
    const mined = latestNonce > slot.tx_nonce ? await this.#findMined(txs) : null;

    if (mined) {
      const known = txs.find((t) => t.block_hash);
      if (!known || known.hash !== mined.tx.hash || known.block_hash !== mined.receipt.blockHash) {
        store.recordMined(slot.digest, mined.tx.hash, mined.receipt);
        log.info('mined', { digest: slot.digest, hash: mined.tx.hash, block: mined.receipt.blockNumber, success: mined.receipt.success });
      }
      const depth = head.number - mined.receipt.blockNumber + 1n;
      if (depth >= BigInt(config.confirmations)) {
        const [state, reason] = mined.tx.kind === 'cancel' ? ['replaced', 'expired_before_mining']
          : mined.receipt.success ? ['final', null] : ['failed', 'reverted_on_chain'];
        store.settle(slot.digest, state, reason);
        log.info('settled', { digest: slot.digest, state });
      }
      return;
    }

    if (slot.state === 'mined') {
      store.recordReorg(slot.digest);
      log.warn('reorged_out', { digest: slot.digest });
    }

    if (latestNonce > slot.tx_nonce) {
      // The nonce is used but none of our hashes has a receipt: a lagging RPC node, a reorg in
      // progress, or somebody else using our key. Wait out the confirmation depth before deciding.
      const block = Number(head.number);
      if (slot.missing_since === null || slot.missing_since > block) {
        store.setMissingSince(slot.tx_nonce, block);
      } else if (block - slot.missing_since >= Math.max(config.confirmations, 3)) {
        store.settle(slot.digest, 'failed', 'relayer_nonce_used_elsewhere');
        log.error('nonce_used_elsewhere', { digest: slot.digest, txNonce: slot.tx_nonce });
      }
      return;
    }
    if (slot.missing_since !== null) store.setMissingSince(slot.tx_nonce, null);

    const last = txs.at(-1);
    if (last.kind === 'action' && head.timestamp > BigInt(slot.deadline)) {
      if (await this.#replace(slot, last, 'cancel')) return;
    } else if (this.now() - last.created_at >= config.stuckMs) {
      if (await this.#replace(slot, last, last.kind)) return;
    }
    if (this.now() - last.sent_at >= config.rebroadcastMs || this.#firstPass(last)) {
      await this.#broadcast(last);
    }
  }

  /** After a restart we cannot know whether the last write-ahead entry ever left the process. */
  #firstPass(tx) {
    return !this.broadcasted?.has(tx.hash);
  }

  async #findMined(txs) {
    const receipts = await Promise.all(txs.map((t) => this.chain.receipt(t.hash)));
    for (const [i, receipt] of receipts.entries()) {
      if (receipt && (await this.chain.blockHash(receipt.blockNumber)) === receipt.blockHash) {
        return { tx: txs[i], receipt };
      }
    }
    return null;
  }

  async #replace(slot, last, kind) {
    const fees = await this.chain.fees();
    const cap = await this.#feeCap();
    // Nodes want at least +10% on both fields to accept a replacement.
    const bump = (x) => (x * 1125n) / 1000n + 1n;
    const minFee = bump(BigInt(last.max_fee));
    // A cancellation is never reimbursed, so it may exceed the tank's ceiling, but not our own.
    const limit = kind === 'cancel' ? this.config.maxGasPrice : cap;
    if (minFee > limit) return false;
    const maxFee = max(minFee, min(this.#bid(fees), limit));
    const maxPriority = min(max(bump(BigInt(last.max_priority)), this.config.priorityFee), maxFee);

    let request;
    if (kind === 'cancel') {
      request = { to: this.account.address, data: '0x', gas: CANCEL_GAS };
    } else {
      const intent = JSON.parse(slot.payload);
      try {
        // A higher gas price can push the fee over what the user signed for. Never pay to find out.
        const plan = await this.gateway.prepare(intent, { gasPrice: maxFee, reservedWei: 0n });
        request = { to: plan.to, data: plan.data, gas: BigInt(last.gas) };
      } catch (e) {
        if (!(e instanceof PublicError)) throw e;
        this.log.info('not_replaced', { digest: slot.digest, code: e.code });
        return false;
      }
    }
    const tx = await this.#sign({ ...request, nonce: slot.tx_nonce, maxFee, maxPriority, kind });
    this.store.recordReplacement(slot.tx_nonce, tx);
    this.log.warn('replacing', { digest: slot.digest, kind, hash: tx.hash, maxFee });
    await this.#broadcast(tx);
    return true;
  }

  async #drain() {
    const queue = this.store.intentsIn('received', this.config.maxQueued);
    if (!queue.length) { this.paused = null; return; }
    for (const row of queue) {
      if (this.stopped || this.store.openSlots().filter((s) => s.state === 'submitted').length >= this.config.maxInFlight) return;
      const [latest, pending, balance, fees, cap] = await Promise.all([
        this.chain.nonce('latest'), this.chain.nonce('pending'), this.chain.balance(), this.chain.fees(), this.#feeCap(),
      ]);
      const txNonce = Math.max(this.store.maxTxNonce() + 1, latest);
      if (pending > txNonce) {
        // Transactions we never recorded are waiting under our key. Sending now would collide.
        this.#pause('foreign_pending_transactions');
        return;
      }
      const maxFee = min(this.#bid(fees), cap);
      if (fees.baseFee + this.config.priorityFee > maxFee) { this.#pause('gas_price_too_high'); await this.#expire(row); continue; }

      let plan;
      const reservedWei = this.reservedWei();
      try {
        plan = await this.gateway.prepare(JSON.parse(row.payload), { gasPrice: maxFee, reservedWei });
      } catch (e) {
        if (!(e instanceof PublicError)) throw e; // RPC trouble: leave it queued and try later
        this.store.settle(row.digest, 'failed', e.code);
        this.log.info('refused', { digest: row.digest, code: e.code });
        continue;
      }
      const cost = plan.gas * maxFee;
      if (balance < reservedWei + cost + this.config.minRelayerBalance) {
        this.#pause('relayer_balance_low');
        await this.#expire(row);
        continue;
      }
      this.paused = null;
      const tx = await this.#sign({
        to: plan.to, data: plan.data, gas: plan.gas, nonce: txNonce, maxFee,
        maxPriority: min(this.config.priorityFee, maxFee), kind: 'action',
      });
      this.store.recordSubmission({ digest: row.digest, txNonce, reservedWei: cost, tx });
      this.log.info('submitted', { digest: row.digest, txNonce, hash: tx.hash });
      await this.#broadcast(tx);
    }
  }

  #pause(reason) {
    if (this.paused !== reason) this.log.error('paused', { reason });
    this.paused = reason;
  }

  async #expire(row) {
    const head = await this.chain.head();
    if (head.timestamp > BigInt(row.deadline)) this.store.settle(row.digest, 'failed', 'expired');
  }

  async #feeCap() {
    return min(this.config.maxGasPrice, await this.gateway.gasPriceCap());
  }

  #bid({ baseFee }) {
    return (baseFee * 5n) / 4n + this.config.priorityFee;
  }

  async #sign({ to, data, gas, nonce, maxFee, maxPriority, kind }) {
    const raw = await this.account.signTransaction({
      type: 'eip1559', chainId: this.config.chainId, to, data, value: 0n, gas, nonce,
      maxFeePerGas: maxFee, maxPriorityFeePerGas: maxPriority,
    });
    return { hash: this.chain.hashOf(raw), raw, kind, maxFee, maxPriority, gas };
  }

  /**
   * The answer to a broadcast proves nothing: a timeout may have been delivered and an error may
   * come from one node of many. So no state changes here; only receipts move an intent forward.
   */
  async #broadcast({ hash, raw }) {
    (this.broadcasted ??= new Set()).add(hash);
    if (this.broadcasted.size > 5_000) this.broadcasted.delete(this.broadcasted.values().next().value);
    this.store.markSent(hash);
    try {
      await this.chain.send(raw);
    } catch (e) {
      this.log.warn('broadcast_uncertain', { hash, error: e });
    }
  }
}

export const min = (a, b) => (a < b ? a : b);
export const max = (a, b) => (a > b ? a : b);
