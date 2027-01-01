// Text typed by the operator <-> exact integers. Nothing here goes through floating point.
import { getAddress, isAddress, keccak256, toBytes } from 'viem';

export class InputError extends Error {}
const fail = (m) => { throw new InputError(m); };

const group = (digits) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

export function parseDecimal(text, decimals) {
  const t = String(text).trim().replaceAll(',', '').replaceAll('，', '');
  if (t === '') fail('请填写数值');
  const m = /^(\d+)(?:\.(\d*))?$/.exec(t);
  if (!m) fail('只能填写不带符号的数字，例如 12.5');
  const frac = (m[2] ?? '').replace(/0+$/, '');
  if (frac.length > decimals) fail(decimals === 0 ? '只能填写整数' : `最多 ${decimals} 位小数`);
  return BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
}

export function formatDecimal(value, decimals, { max = decimals, grouped = true } = {}) {
  const v = BigInt(value);
  const s = (v < 0n ? -v : v).toString().padStart(decimals + 1, '0');
  const int = s.slice(0, s.length - decimals);
  let frac = decimals ? s.slice(-decimals).replace(/0+$/, '') : '';
  const cut = frac.length > max;
  if (cut) frac = frac.slice(0, max).replace(/0+$/, '');
  // A shortened non-zero number must not look like an exact zero.
  const tiny = cut && v !== 0n && /^0+$/.test(int) && frac === '';
  if (tiny) return `<0.${'0'.repeat(max - 1)}1`;
  return `${v < 0n ? '-' : ''}${grouped ? group(int) : int}${frac ? `.${frac}` : ''}`;
}

const DURATION = { s: 1n, m: 60n, h: 3600n, d: 86400n };
export function parseDuration(text) {
  const t = String(text).trim().toLowerCase();
  if (t === '') fail('请填写时长');
  if (!/^(\d+\s*[smhd]?\s*)+$/.test(t)) fail('写法示例：90s、30m、2h、1d，或直接写秒数');
  let total = 0n;
  const parts = [...t.matchAll(/(\d+)\s*([smhd])?/g)];
  if (parts.length > 1 && parts.some((p) => !p[2])) fail('写多段时每段都要带单位，例如 1h 30m');
  for (const [, n, u] of parts) total += BigInt(n) * DURATION[u ?? 's'];
  return total;
}
export function formatDuration(seconds) {
  let s = BigInt(seconds);
  if (s === 0n) return '0 秒';
  const out = [];
  for (const [k, label] of [['d', '天'], ['h', '小时'], ['m', '分'], ['s', '秒']]) {
    const n = s / DURATION[k];
    if (n) out.push(`${n} ${label}`);
    s %= DURATION[k];
  }
  return out.join(' ');
}
/** The same in the notation parseDuration reads: 5400 -> "1h 30m". */
export function durationText(seconds) {
  let s = BigInt(seconds);
  const out = [];
  for (const k of ['d', 'h', 'm', 's']) { const n = s / DURATION[k]; if (n) out.push(`${n}${k}`); s %= DURATION[k]; }
  return out.join(' ') || '0s';
}
/** Two largest units, for countdowns. */
export const formatSpan = (seconds) => formatDuration(seconds < 0n ? 0n : seconds).split(/(?<=[天时分秒]) /).slice(0, 2).join(' ');

export function parseAddress(text) {
  const t = String(text).trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(t)) fail('地址应为 0x 开头的 42 个字符');
  if (!isAddress(t, { strict: true })) fail('地址大小写校验不符，可能抄错了一位');
  const a = getAddress(t);
  if (BigInt(a) <= 0xffffn) fail('零地址和系统预编译地址不能使用');
  return a;
}
export function parseAddressList(text) {
  const list = String(text).split(/[\s,，;；]+/).filter(Boolean).map(parseAddress);
  if (!list.length) fail('请至少填写一个地址');
  const sorted = [...list].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));
  sorted.forEach((a, i) => { if (i && a === sorted[i - 1]) fail(`地址重复：${a}`); });
  return sorted;
}

export const shortAddress = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const shortHash = (h) => `${h.slice(0, 10)}…${h.slice(-6)}`;

export const MAX_U64 = 2n ** 64n - 1n;
const two = (n) => String(n).padStart(2, '0');
export function formatTime(ts) {
  if (BigInt(ts) === MAX_U64) return '永久';
  const d = new Date(Number(ts) * 1000);
  if (Number.isNaN(d.getTime())) return `时间戳 ${ts}`;
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}
export function parseTime(text) {
  const m = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)$/.exec(String(text).trim());
  if (!m) fail('请选择日期和时间');
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  if (d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) fail('没有这一天');
  return BigInt(Math.floor(d.getTime() / 1000));
}

// Reasons go on chain as keccak256 of a short code (DESIGN.md). Known codes can be shown by name again.
export const REASONS = {
  'stolen-funds': '资金被盗或来源可疑',
  'abuse-farming': '批量开号、刷免费额度',
  'result-cheating': '比赛作弊',
  sanctions: '制裁或合规要求',
  'security-incident': '安全事件处置',
  'bad-result': '比赛结果有误',
  'review-cleared': '复核后解除',
  'added-by-mistake': '误加，更正',
};
export const reasonHash = (code) => keccak256(toBytes(code));
const REASON_BY_HASH = new Map(Object.entries(REASONS).map(([code, label]) => [reasonHash(code), `${label}（${code}）`]));
export const formatReason = (hash) => REASON_BY_HASH.get(hash) ?? `自定义原因 ${shortHash(hash)}`;

/** bytes32("markupBps") -> "markupBps" */
export function bytes32Text(hex) {
  const bytes = toBytes(hex);
  const end = bytes.indexOf(0);
  const s = new TextDecoder().decode(end === -1 ? bytes : bytes.slice(0, end));
  return /^[\x20-\x7e]+$/.test(s) ? s : shortHash(hex);
}
