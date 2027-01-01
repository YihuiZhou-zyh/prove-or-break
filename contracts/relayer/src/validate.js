// Strict schemas: every key must be known and present, and numbers are canonical decimal strings,
// so there is exactly one way to write a given intent.
import { getAddress } from 'viem';
import { TYPES } from './eip712.js';
import { PublicError } from './errors.js';

const MAX_PROOF = 32;
const ZERO = '0x0000000000000000000000000000000000000000';

const bad = (field) => new PublicError(400, 'invalid_request', `Invalid or missing field: ${field}.`);

function object(v, field, required, optional = []) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw bad(field);
  for (const k of Object.keys(v)) if (!required.includes(k) && !optional.includes(k)) throw bad(`${field} (unknown key)`);
  for (const k of required) if (!Object.hasOwn(v, k)) throw bad(`${field}.${k}`);
  return v;
}

function uint(v, field, bits = 256) {
  if (typeof v !== 'string' || !/^(0|[1-9]\d{0,77})$/.test(v)) throw bad(field);
  const n = BigInt(v);
  if (n >= 1n << BigInt(bits)) throw bad(field);
  return n;
}

function addr(v, field) {
  if (typeof v !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(v) || v === ZERO) throw bad(field);
  return getAddress(v.toLowerCase());
}

function hex(v, field, bytes) {
  if (typeof v !== 'string' || !new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(v)) throw bad(field);
  return v.toLowerCase();
}

const PARSERS = {
  address: addr,
  uint8: (v, f) => Number(uint(v, f, 8)),
  uint256: (v, f) => uint(v, f),
  bytes32: (v, f) => hex(v, f, 32),
};

function fields(type, raw, names) {
  object(raw, 'intent', names);
  const out = {};
  for (const { name, type: t } of TYPES[type]) if (names.includes(name)) out[name] = PARSERS[t](raw[name], `intent.${name}`);
  if (type === 'Action' && out.kind > 3) throw bad('intent.kind');
  return out;
}

function typeName(v) {
  if (typeof v !== 'string' || !Object.hasOwn(TYPES, v)) throw bad('type');
  return v;
}

export function parseRelay(body) {
  object(body, 'body', ['type', 'intent', 'signature'], ['permit', 'proof']);
  const type = typeName(body.type);
  const message = fields(type, body.intent, TYPES[type].map((f) => f.name));
  const signature = hex(body.signature, 'signature', 65);

  let permit = null;
  if (body.permit !== undefined) {
    const p = object(body.permit, 'permit', ['value', 'deadline', 'signature']);
    permit = { value: uint(p.value, 'permit.value'), deadline: uint(p.deadline, 'permit.deadline'), signature: hex(p.signature, 'permit.signature', 65) };
  }

  let proof = null;
  if (type === 'Claim') {
    if (!Array.isArray(body.proof) || body.proof.length > MAX_PROOF) throw bad('proof');
    proof = body.proof.map((p, i) => hex(p, `proof[${i}]`, 32));
  } else if (body.proof !== undefined) {
    throw bad('proof');
  }
  return { type, message, signature, permit, proof };
}

/** What decides the price: who, which operation, and the amount for a redemption. */
export function parseQuote(body) {
  object(body, 'body', ['type', 'user'], ['kind', 'amount', 'sessionKey']);
  const type = typeName(body.type);
  const user = addr(body.user, 'user');
  const message = {};
  if (type === 'Action') {
    message.kind = PARSERS.uint8(body.kind, 'kind');
    if (message.kind > 3) throw bad('kind');
  } else if (body.kind !== undefined) throw bad('kind');
  if (type === 'Redeem') message.amount = uint(body.amount, 'amount');
  else if (body.amount !== undefined) throw bad('amount');
  let sessionKey = null;
  if (body.sessionKey !== undefined) {
    if (type !== 'Action') throw new PublicError(422, 'session_key_not_allowed', 'Only actions may be signed by a session key.');
    sessionKey = addr(body.sessionKey, 'sessionKey');
  }
  return { type, user, message, sessionKey };
}

export function parseId(id) {
  if (!/^0x[0-9a-f]{64}$/.test(id)) throw new PublicError(400, 'invalid_id', 'The id is not valid.');
  return id;
}

/** Bigint-free form for the database, and back. */
export const toRow = (v) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? `${x}n` : x)));
export const fromRow = (v) => JSON.parse(JSON.stringify(v), (_, x) => (typeof x === 'string' && /^\d+n$/.test(x) ? BigInt(x.slice(0, -1)) : x));
