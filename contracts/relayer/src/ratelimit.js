// Token bucket per key, in a map that can never grow past `maxKeys`. Map order is
// least-recently-used first, so eviction drops the key that has been quiet the longest.
export class RateLimiter {
  constructor({ capacity, refillPerSec, maxKeys = 10_000, now = Date.now }) {
    Object.assign(this, { capacity, refillPerSec, maxKeys, now });
    this.buckets = new Map();
  }

  /** Returns 0 when allowed, otherwise the number of seconds to wait. */
  take(key) {
    const t = this.now();
    const prev = this.buckets.get(key);
    let tokens = this.capacity;
    if (prev) {
      tokens = Math.min(this.capacity, prev.tokens + ((t - prev.t) / 1000) * this.refillPerSec);
      this.buckets.delete(key);
    } else if (this.buckets.size >= this.maxKeys) {
      this.buckets.delete(this.buckets.keys().next().value);
    }
    const ok = tokens >= 1;
    this.buckets.set(key, { tokens: ok ? tokens - 1 : tokens, t });
    return ok ? 0 : Math.ceil((1 - tokens) / this.refillPerSec);
  }
}

/** At most `limit` running, at most `maxWaiting` queued. Anything beyond that is refused. */
export class Gate {
  constructor(limit, maxWaiting) {
    Object.assign(this, { limit, maxWaiting, active: 0, waiting: [] });
  }

  async run(fn, onFull) {
    if (this.active >= this.limit) {
      if (this.waiting.length >= this.maxWaiting) throw onFull();
      await new Promise((resolve) => this.waiting.push(resolve));
    } else {
      this.active++;
    }
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}

/** IPv6 callers usually control a whole /64, so that is the unit we limit. */
export function ipKey(ip) {
  if (!ip) return 'unknown';
  const v4 = ip.match(/^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4) return v4[1];
  const [head, tail] = ip.toLowerCase().split('%')[0].split('::');
  const h = head ? head.split(':') : [];
  if (tail !== undefined) {
    const t = tail ? tail.split(':') : [];
    while (h.length + t.length < 8) h.push('0');
    h.push(...t);
  }
  return h.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}
