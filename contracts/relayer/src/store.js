// Durable state. node:sqlite was chosen over an append log because the double-spend rules here are
// uniqueness constraints that span rows, and SQLite enforces them inside one atomic commit:
//   - one intent per digest                     (primary key of intents)
//   - one open intent per user and nonce        (partial unique index)
//   - one intent per relayer transaction nonce, and one transaction nonce per intent (slots)
//   - a signed transaction is on disk before it is broadcast (slot + tx in one transaction)
// It is built into Node, so viem stays the only dependency. synchronous=FULL plus fullfsync makes a
// commit survive power loss on macOS too, and the exclusive lock stops a second relayer process
// from sharing the file and racing on the transaction nonce.
import { createHmac, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, closeSync, openSync } from 'node:fs';

export const OPEN_STATES = ['received', 'submitted', 'mined'];
const TRANSITIONS = {
  received: ['submitted', 'failed'],
  submitted: ['mined', 'failed'],
  mined: ['submitted', 'final', 'failed', 'replaced'], // back to submitted = reorged out
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS intents (
  digest     TEXT PRIMARY KEY,
  type       TEXT NOT NULL,
  user       TEXT NOT NULL,
  nonce      TEXT NOT NULL,
  deadline   INTEGER NOT NULL,
  payload    TEXT NOT NULL,
  state      TEXT NOT NULL CHECK (state IN ('received','submitted','mined','final','failed','replaced')),
  reason     TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS one_open_intent_per_nonce
  ON intents (user, nonce) WHERE state IN ('received','submitted','mined');
CREATE INDEX IF NOT EXISTS intents_by_state ON intents (state, created_at);
CREATE INDEX IF NOT EXISTS reverts_by_user ON intents (user, updated_at) WHERE reason = 'reverted_on_chain';
CREATE TABLE IF NOT EXISTS slots (
  tx_nonce      INTEGER PRIMARY KEY,
  digest        TEXT NOT NULL UNIQUE REFERENCES intents (digest) ON DELETE CASCADE,
  reserved_wei  TEXT NOT NULL,
  missing_since INTEGER
) STRICT;
CREATE TABLE IF NOT EXISTS txs (
  hash         TEXT PRIMARY KEY,
  tx_nonce     INTEGER NOT NULL REFERENCES slots (tx_nonce) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('action','cancel')),
  raw          TEXT NOT NULL,
  max_fee      TEXT NOT NULL,
  max_priority TEXT NOT NULL,
  gas          TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  sent_at      INTEGER NOT NULL,
  block_number INTEGER,
  block_hash   TEXT,
  success      INTEGER
) STRICT;
-- Calls the tank sponsors, kept for the free limits. ip_hash is only set while its day lasts.
CREATE TABLE IF NOT EXISTS free_uses (
  digest    TEXT PRIMARY KEY REFERENCES intents (digest) ON DELETE CASCADE,
  at        INTEGER NOT NULL,
  day       INTEGER NOT NULL,
  cost_gwei INTEGER NOT NULL,
  ip_hash   TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS free_uses_by_ip ON free_uses (day, ip_hash);
CREATE INDEX IF NOT EXISTS free_uses_by_time ON free_uses (at);
CREATE TABLE IF NOT EXISTS ip_salts (day INTEGER PRIMARY KEY, salt TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS txs_by_nonce ON txs (tx_nonce, created_at);
`;

export class DuplicateNonceError extends Error {}

/** scope is 'ip' (this address used its free actions) or 'hour' (everybody together did). */
export class FreeLimitError extends Error {
  constructor(scope, retryAfter) {
    super(scope);
    Object.assign(this, { scope, retryAfter });
  }
}

const DAY = 86_400;
const HOUR = 3_600;
const toGwei = (wei) => Number((wei + 999_999_999n) / 1_000_000_000n);

export class Store {
  constructor(path, { now = Date.now, ipSecret = '' } = {}) {
    this.now = now;
    this.ipSecret = ipSecret;
    if (path !== ':memory:') {
      closeSync(openSync(path, 'a', 0o600));
      chmodSync(path, 0o600);
    }
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA locking_mode = EXCLUSIVE; PRAGMA busy_timeout = 0;`);
    try {
      this.db.exec(`PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA fullfsync = ON; PRAGMA secure_delete = ON;
        PRAGMA foreign_keys = ON; BEGIN EXCLUSIVE; ${SCHEMA} COMMIT;`);
    } catch (e) {
      this.db.close();
      if (/locked|busy/i.test(e.message)) {
        throw new Error('the relayer database is in use by another process; refusing to start');
      }
      throw e;
    }
    this.cache = new Map();
  }

  #sql(text) {
    let s = this.cache.get(text);
    if (!s) this.cache.set(text, (s = this.db.prepare(text)));
    return s;
  }

  #atomic(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Ties the file to one chain, gateway and relayer key. Throws if it belongs to another setup. */
  bind(identity) {
    this.#atomic(() => {
      for (const [k, v] of Object.entries(identity)) {
        const row = this.#sql('SELECT value FROM meta WHERE key = ?').get(k);
        if (!row) this.#sql('INSERT INTO meta VALUES (?, ?)').run(k, String(v));
        else if (row.value !== String(v)) {
          throw new Error(`the relayer database belongs to a different ${k}; use a separate DB_PATH`);
        }
      }
    });
  }

  getIntent(digest) {
    return this.#sql('SELECT * FROM intents WHERE digest = ?').get(digest);
  }

  openIntentFor(user, nonce) {
    return this.#sql(`SELECT * FROM intents WHERE user = ? AND nonce = ?
      AND state IN ('received','submitted','mined')`).get(user, String(nonce));
  }

  countByState(state) {
    return this.#sql('SELECT count(*) AS n FROM intents WHERE state = ?').get(state).n;
  }

  revertsSince(user, since) {
    return this.#sql(`SELECT count(*) AS n FROM intents WHERE reason = 'reverted_on_chain'
      AND user = ? AND updated_at >= ?`).get(user, since).n;
  }

  intentsIn(state, limit = 1000) {
    return this.#sql('SELECT * FROM intents WHERE state = ? ORDER BY created_at, rowid LIMIT ?').all(state, limit);
  }

  /**
   * Returns true when inserted, false when this digest is already known.
   * Throws DuplicateNonceError when another open intent holds the same user nonce, and
   * FreeLimitError when `free` (see freeLimit) is over a limit. Checking and counting happen in one
   * transaction, so parallel requests from many accounts cannot overshoot.
   */
  insertIntent({ digest, type, user, nonce, deadline, payload, free = null }) {
    return this.#atomic(() => {
      if (this.getIntent(digest)) return false;
      if (this.openIntentFor(user, nonce)) throw new DuplicateNonceError();
      const use = free && this.#checkFree(free);
      const t = this.now();
      this.#sql(`INSERT INTO intents VALUES (?, ?, ?, ?, ?, ?, 'received', NULL, ?, ?)`)
        .run(digest, type, user, String(nonce), Number(deadline), JSON.stringify(payload), t, t);
      if (use) {
        this.#sql('INSERT INTO free_uses VALUES (?, ?, ?, ?, ?)').run(digest, free.at, use.day, toGwei(free.costWei), use.ipHash);
      }
      return true;
    });
  }

  /** Throws the FreeLimitError that insertIntent would throw now, without counting anything. */
  checkFreeLimit(free) {
    this.#atomic(() => this.#checkFree(free));
  }

  /**
   * free = { at, ip, costWei, hourlyWei, perIp, enforce }, with `at` in chain seconds so that our day is
   * the contract's day. Without an ip only the hourly limit applies; enforce = false only counts.
   */
  #checkFree({ at, ip, costWei, hourlyWei, perIp, enforce = true }) {
    const { day, salt } = this.#ipDay(at);
    if (!enforce) return { day, ipHash: null };
    const ipHash = ip === null ? null : createHmac('sha256', salt + this.ipSecret).update(ip).digest('hex');
    if (ipHash) {
      const used = this.#sql('SELECT count(*) AS n FROM free_uses WHERE day = ? AND ip_hash = ?').get(day, ipHash).n;
      if (used >= perIp) throw new FreeLimitError('ip', Math.max(1, (day + 1) * DAY - at));
    }
    const hour = this.#sql('SELECT coalesce(sum(cost_gwei), 0) AS spent, min(at) AS first FROM free_uses WHERE at > ?').get(at - HOUR);
    // The first one in an hour always fits, or a small budget could never be used at all.
    if (hour.spent > 0 && hour.spent + toGwei(costWei) > toGwei(hourlyWei)) {
      throw new FreeLimitError('hour', Math.max(1, hour.first + HOUR - at));
    }
    return { day, ipHash };
  }

  /** The salt of the current day. Starting a day erases the hashes and salts of earlier ones. */
  #ipDay(at) {
    const last = this.#sql('SELECT day, salt FROM ip_salts ORDER BY day DESC LIMIT 1').get();
    const day = Math.floor(at / DAY);
    // Never back to an earlier day: its salt is gone, so its counts would start again from zero.
    if (last && last.day >= day) return last;
    const salt = randomBytes(32).toString('hex');
    this.#sql('UPDATE free_uses SET ip_hash = NULL WHERE ip_hash IS NOT NULL').run();
    this.#sql('DELETE FROM free_uses WHERE at <= ?').run(at - HOUR);
    this.#sql('DELETE FROM ip_salts').run();
    this.#sql('INSERT INTO ip_salts VALUES (?, ?)').run(day, salt);
    return { day, salt };
  }

  /** Call now and then, so yesterday's hashes also go when nobody plays. */
  forgetOldIps(at) {
    this.#atomic(() => this.#ipDay(at));
  }

  #move(digest, to, reason = null) {
    const row = this.getIntent(digest);
    if (!row || !TRANSITIONS[row.state]?.includes(to)) {
      throw new Error(`illegal transition ${row?.state} -> ${to}`);
    }
    this.#sql('UPDATE intents SET state = ?, reason = ?, updated_at = ? WHERE digest = ?')
      .run(to, reason, this.now(), digest);
    // Refused before anything was sent: nothing was sponsored. A revert still counts.
    if (row.state === 'received' && to === 'failed') this.#sql('DELETE FROM free_uses WHERE digest = ?').run(digest);
  }

  /** Write-ahead: the slot, the signed transaction and the state change commit together. */
  recordSubmission({ digest, txNonce, reservedWei, tx }) {
    this.#atomic(() => {
      this.#move(digest, 'submitted');
      this.#sql('INSERT INTO slots VALUES (?, ?, ?, NULL)').run(txNonce, digest, String(reservedWei));
      this.#insertTx(txNonce, tx);
    });
  }

  /** A further signed transaction for the SAME transaction nonce (fee bump or cancel). */
  recordReplacement(txNonce, tx) {
    this.#atomic(() => this.#insertTx(txNonce, tx));
  }

  #insertTx(txNonce, { hash, kind, raw, maxFee, maxPriority, gas }) {
    const t = this.now();
    this.#sql('INSERT INTO txs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)')
      .run(hash, txNonce, kind, raw, String(maxFee), String(maxPriority), String(gas), t, t);
  }

  markSent(hash) {
    this.#sql('UPDATE txs SET sent_at = ? WHERE hash = ?').run(this.now(), hash);
  }

  /** Slots whose intent is not settled yet, lowest transaction nonce first. */
  openSlots() {
    return this.#sql(`SELECT s.*, i.state, i.deadline, i.type, i.user, i.payload FROM slots s
      JOIN intents i ON i.digest = s.digest
      WHERE i.state IN ('submitted','mined') ORDER BY s.tx_nonce`).all();
  }

  txsFor(txNonce) {
    return this.#sql('SELECT * FROM txs WHERE tx_nonce = ? ORDER BY created_at, rowid').all(txNonce);
  }

  txsForDigest(digest) {
    return this.#sql(`SELECT t.* FROM txs t JOIN slots s ON s.tx_nonce = t.tx_nonce
      WHERE s.digest = ? ORDER BY t.created_at, t.rowid`).all(digest);
  }

  maxTxNonce() {
    const row = this.#sql('SELECT max(tx_nonce) AS n FROM slots').get();
    return row.n === null ? -1 : row.n;
  }

  setMissingSince(txNonce, block) {
    this.#sql('UPDATE slots SET missing_since = ? WHERE tx_nonce = ?').run(block, txNonce);
  }

  /** Records which attempt was mined. Also used when a reorg moved it to another block. */
  recordMined(digest, hash, { blockNumber, blockHash, success, costWei }) {
    this.#atomic(() => {
      if (costWei !== undefined) this.#sql('UPDATE free_uses SET cost_gwei = ? WHERE digest = ?').run(toGwei(costWei), digest);
      const slot = this.#sql('SELECT tx_nonce FROM slots WHERE digest = ?').get(digest);
      this.#sql('UPDATE txs SET block_number = NULL, block_hash = NULL, success = NULL WHERE tx_nonce = ?').run(slot.tx_nonce);
      this.#sql('UPDATE txs SET block_number = ?, block_hash = ?, success = ? WHERE hash = ?')
        .run(Number(blockNumber), blockHash, success ? 1 : 0, hash);
      this.#sql('UPDATE slots SET missing_since = NULL WHERE tx_nonce = ?').run(slot.tx_nonce);
      if (this.getIntent(digest).state === 'submitted') this.#move(digest, 'mined');
    });
  }

  recordReorg(digest) {
    this.#atomic(() => {
      this.#sql(`UPDATE txs SET block_number = NULL, block_hash = NULL, success = NULL
        WHERE tx_nonce = (SELECT tx_nonce FROM slots WHERE digest = ?)`).run(digest);
      this.#move(digest, 'submitted', 'reorged');
    });
  }

  settle(digest, state, reason = null) {
    this.#atomic(() => this.#move(digest, state, reason));
  }

  /** Forget settled intents whose deadline is long past: the chain would reject them anyway. */
  prune(olderThanMs) {
    const cutoff = this.now() - olderThanMs;
    return this.#sql(`DELETE FROM intents WHERE state IN ('final','failed','replaced')
      AND updated_at < ? AND deadline < ?
      AND digest NOT IN (SELECT digest FROM slots WHERE tx_nonce = (SELECT max(tx_nonce) FROM slots))`)
      .run(cutoff, Math.floor(cutoff / 1000)).changes;
  }

  close() {
    this.cache.clear();
    this.db.close();
  }
}
