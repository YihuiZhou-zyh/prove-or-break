import http from 'node:http';
import { RateLimiter, Gate, ipKey } from './ratelimit.js';
import { PublicError } from './errors.js';

const ROUTES = {
  'POST /quote': (s, body, from) => s.quote(body, from),
  'POST /relay': (s, body, from) => s.relay(body, from),
};

/** HTTP shell only: limits, CORS, JSON and error hygiene. All decisions live in the service. */
export function createServer({ service, config, log }) {
  const ipLimiter = new RateLimiter(config.ipLimit);
  const gate = new Gate(16, 64);
  const allowed = new Set(config.corsOrigins);
  let warned = false;

  const server = http.createServer({
    headersTimeout: 5_000,
    requestTimeout: 10_000,
    keepAliveTimeout: 5_000,
    maxHeaderSize: 8_192,
    connectionsCheckingInterval: 2_000,
  }, (req, res) => {
    handle(req, res).catch((e) => {
      log.error('unhandled', { error: e });
      res.destroy();
    });
  });
  server.maxConnections = 256;
  server.maxRequestsPerSocket = 100;
  return server;

  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Origin');
    try {
      const origin = req.headers.origin;
      if (origin !== undefined) {
        if (!allowed.has(origin)) throw new PublicError(403, 'origin_not_allowed', 'This origin may not call the relayer.');
        res.setHeader('Access-Control-Allow-Origin', origin);
      }
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.setHeader('Access-Control-Max-Age', '600');
        res.writeHead(204).end();
        return;
      }
      const ip = ipKey(clientIp(req));
      const wait = ipLimiter.take(ip);
      if (wait) throw new PublicError(429, 'rate_limited', 'Too many requests.', { retryAfter: wait });

      const path = (req.url ?? '/').split('?')[0];
      let run;
      if (req.method === 'POST' && ROUTES[`POST ${path}`]) {
        const body = await readJson(req);
        run = () => ROUTES[`POST ${path}`](service, body, { ip });
      } else if (req.method === 'GET' && path === '/health') {
        run = () => service.health();
      } else if (req.method === 'GET' && path.startsWith('/status/')) {
        run = () => service.status(path.slice('/status/'.length));
      } else {
        throw new PublicError(404, 'not_found', 'No such endpoint.');
      }
      const result = await withTimeout(
        gate.run(run, () => new PublicError(503, 'busy', 'The relayer is busy. Try again shortly.')),
        config.requestTimeoutMs,
      );
      send(res, result.status ?? 200, result.body);
    } catch (e) {
      if (!(e instanceof PublicError)) log.error('request_failed', { error: e });
      const err = e instanceof PublicError ? e : new PublicError(500, 'internal', 'Something went wrong.');
      if (err.extra?.retryAfter) res.setHeader('Retry-After', String(err.extra.retryAfter));
      // The rest of an oversized or malformed upload is not worth reading.
      if (!req.complete) res.setHeader('Connection', 'close');
      send(res, err.status, { error: { code: err.code, message: err.message, ...err.extra } });
      if (!req.complete) req.resume().setTimeout(1_000, () => req.destroy());
    }
  }

  function clientIp(req) {
    if (!config.trustProxy && !warned && req.headers['x-forwarded-for'] !== undefined) {
      warned = true;
      log.warn('proxy_not_trusted', { hint: 'behind a proxy all users share one IP limit; set TRUST_PROXY=1' });
    }
    if (config.trustProxy) {
      // Only the last hop is written by our own proxy; everything before it is client-supplied.
      const last = String(req.headers['x-forwarded-for'] ?? '').split(',').pop().trim();
      if (last) return last;
    }
    return req.socket.remoteAddress;
  }

  async function readJson(req) {
    if (!/^application\/json(\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
      throw new PublicError(415, 'unsupported_media_type', 'Send application/json.');
    }
    const tooLarge = () => new PublicError(413, 'body_too_large', `The body may be at most ${config.maxBodyBytes} bytes.`);
    if (Number(req.headers['content-length']) > config.maxBodyBytes) throw tooLarge();
    const chunks = [];
    let size = 0;
    for await (const c of req.iterator({ destroyOnReturn: false })) {
      size += c.length;
      if (size > config.maxBodyBytes) throw tooLarge();
      chunks.push(c);
    }
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    } catch {
      throw new PublicError(400, 'bad_json', 'The body is not valid JSON.');
    }
  }
}

function send(res, status, body) {
  if (res.headersSent || res.destroyed) return;
  const text = JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new PublicError(504, 'timeout',
      'The request took too long. Check /status before trying again.')), ms);
  });
  promise.catch(() => {}); // a late failure after the timeout has nobody left to report to
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
