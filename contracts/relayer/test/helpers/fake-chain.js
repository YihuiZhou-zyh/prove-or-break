import { keccak256, parseTransaction } from 'viem';

/** An in-memory chain that decodes the real signed transactions, so nonces and hashes are genuine. */
export class FakeChain {
  constructor() {
    Object.assign(this, { blocks: [], mempool: new Map(), nonceBase: 0, extraPending: 0,
      balanceWei: 10n ** 21n, baseFee: 10n ** 10n, sent: [], sendError: null, dropSends: false, salt: 0, now: 1_000_000 });
    this.mine();
  }
  #hash(n) { return keccak256(new TextEncoder().encode(`${this.salt}:${n}`)); }
  get included() { return this.blocks.flatMap((b) => b.txs); }
  /** Mines every mempool transaction that is next in nonce order, or an empty block. */
  mine({ empty = false, success = () => true } = {}) {
    const number = BigInt(this.blocks.length);
    const txs = [];
    while (!empty) {
      const n = this.nonceBase + this.included.length + txs.length;
      const tx = [...this.mempool.values()].find((t) => t.nonce === n);
      if (!tx) break;
      this.mempool.delete(tx.hash);
      for (const [h, t] of this.mempool) if (t.nonce === n) this.mempool.delete(h);
      txs.push({ ...tx, success: success(tx) });
    }
    this.blocks.push({ number, hash: this.#hash(number), timestamp: BigInt(this.now), txs });
  }
  /** Drops the last n blocks and replaces them with empty ones on another fork. */
  reorg(n) {
    this.salt++;
    this.blocks.splice(-n);
    for (let i = 0; i < n; i++) this.mine({ empty: true });
  }
  async head() { const b = this.blocks.at(-1); return { number: b.number, timestamp: BigInt(this.now) }; }
  async blockHash(n) { return this.blocks[Number(n)]?.hash ?? null; }
  async nonce(tag) {
    const latest = this.nonceBase + this.included.length;
    return tag === 'pending' ? latest + this.extraPending + this.mempool.size : latest;
  }
  async balance() { return this.balanceWei; }
  async fees() { return { baseFee: this.baseFee }; }
  async receipt(hash) {
    for (const b of this.blocks) {
      const tx = b.txs.find((t) => t.hash === hash);
      if (tx) return { blockNumber: b.number, blockHash: b.hash, success: tx.success };
    }
    return null;
  }
  async send(raw) {
    const hash = keccak256(raw);
    const p = parseTransaction(raw);
    this.sent.push({ hash, nonce: p.nonce ?? 0, maxFee: p.maxFeePerGas, to: p.to, data: p.data ?? '0x' });
    if (!this.dropSends) {
      const nonce = p.nonce ?? 0;
      const old = [...this.mempool.values()].find((t) => t.nonce === nonce);
      if (old && p.maxFeePerGas > old.maxFee) this.mempool.delete(old.hash);
      if (!old || p.maxFeePerGas > old.maxFee) this.mempool.set(hash, { hash, nonce, maxFee: p.maxFeePerGas, to: p.to, data: p.data ?? '0x' });
    }
    if (this.sendError) throw this.sendError;
    return hash;
  }
  hashOf(raw) { return keccak256(raw); }
}
