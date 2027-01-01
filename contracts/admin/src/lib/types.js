// How each kind of value is typed in, checked and shown.
import { ROLE } from './contracts.js';
import {
  InputError, MAX_U64, durationText, formatDecimal, formatDuration, formatReason, formatTime, parseAddress, parseAddressList, parseDecimal,
  parseDuration, parseTime, reasonHash,
} from './units.js';

export const ROLE_INFO = {
  ADMIN: ['总管理员', '授予和撤销角色、解除暂停、换网关'],
  GUARDIAN: ['守护者', '立即暂停模块，取消排队中的操作；不能动资金，不能解除暂停'],
  PRICING: ['定价', '动作价格、加价比例、赎回费、VIP 等级权益、最短间隔'],
  RATE: ['汇率', 'TAO 与 pbUSD 的汇率，受变动幅度和间隔限制'],
  TANK: ['Gas 管理', 'gas tank 的上限和预算、提取余额、gas 开销估计'],
  TREASURY: ['国库', '从国库提取 pbUSD'],
  LIMITS_RAISE: ['调高限额', '调高铸造和赎回的滚动限额'],
  LIMITS_LOWER: ['调低限额', '调低铸造和赎回的滚动限额，立即生效'],
  COMPLIANCE: ['合规', '加入和移出黑名单'],
  VIP_MANAGER: ['VIP 管理', '加入和移出 VIP 白名单、设定等级和到期时间'],
  RESULT_ADMIN: ['赛果管理', '验证者集合、签名门槛、挑战期'],
  RESULT_VETO: ['赛果否决', '在挑战期内否决比赛结果'],
  RELAYER: ['中继', '替用户提交已签名的意图，由 gas tank 报销'],
  GATEWAY: ['网关合约', '只应由 PetGateway 合约持有'],
};
const ROLE_NAME = new Map(Object.entries(ROLE).map(([k, v]) => [v, k]));
export const PUBLIC_ROLE = MAX_U64;
export const roleKey = (id) => ROLE_NAME.get(Number(id)) ?? null;
export function roleLabel(id) {
  if (BigInt(id) === PUBLIC_ROLE) return '所有人（公开）';
  const k = roleKey(id);
  return k ? `${ROLE_INFO[k]?.[0] ?? k} ${k}` : `未知角色 ${id}`;
}

export const OPS = ['孵化', '训练', '参赛', '补充体力', '转账', '赎回', '授权会话密钥'];
export const TIERS = ['普通用户', 'VIP 1', 'VIP 2', 'VIP 3'];

const scaled = (decimals, unit) => ({
  unit, decimals,
  parse: (t) => parseDecimal(t, decimals),
  format: (v) => `${formatDecimal(v, decimals)} ${unit}`,
  text: (v) => formatDecimal(v, decimals, { grouped: false }),
});
const pick = (options) => ({
  options,
  parse: (t) => { if (!options.some(([v]) => v === String(t))) throw new InputError('请选择一项'); return Number(t); },
  format: (v) => options.find(([k]) => k === String(v))?.[1] ?? `未知值 ${v}`,
  text: String,
});

/** input: number | text | area | select | check | time | reason */
export const TYPES = {
  pbusd: { input: 'number', ...scaled(6, 'pbUSD') },
  tao: { input: 'number', ...scaled(18, 'TAO') },
  gwei: { input: 'number', ...scaled(9, 'gwei') },
  rate: { input: 'number', ...scaled(6, 'pbUSD / TAO') },
  percent: { input: 'number', ...scaled(2, '%'), format: (v) => `${formatDecimal(v, 2)}%` },
  count: { input: 'number', ...scaled(0, ''), format: (v) => formatDecimal(v, 0) },
  gas: { input: 'number', ...scaled(0, 'gas') },
  duration: { input: 'text', placeholder: '例如 30m、2h、1d', parse: parseDuration, format: formatDuration, text: durationText },
  address: { input: 'text', placeholder: '0x…', parse: parseAddress, format: String, text: String, isAddress: true },
  addresses: { input: 'area', placeholder: '每行一个地址', parse: parseAddressList, format: (v) => v.join('\n'), text: (v) => v.join('\n'), isAddress: true },
  bool: { input: 'check', parse: (v) => v === true || v === 'true', format: (v) => (v ? '是' : '否'), text: (v) => v },
  time: {
    input: 'time', format: formatTime,
    parse: (t) => (t === 'forever' ? MAX_U64 : parseTime(t)),
    text: (v) => (BigInt(v) === MAX_U64 ? 'forever' : formatTime(v).replace(' ', 'T')),
  },
  reason: {
    input: 'reason', format: formatReason, text: () => '',
    parse: (t) => { const c = String(t).trim(); if (!c) throw new InputError('必须写明原因'); return reasonHash(c); },
  },
  role: { input: 'select', ...pick(Object.entries(ROLE).map(([k, id]) => [String(id), roleLabel(id)])), format: roleLabel },
  op: { input: 'select', ...pick(OPS.map((l, i) => [String(i), l])) },
  tier: { input: 'select', ...pick(TIERS.map((l, i) => [String(i), l])) },
  label: {
    input: 'text', format: String, text: String,
    parse: (t) => { const s = String(t).trim(); if (!s || s.length > 64) throw new InputError('1 到 64 个字符'); return s; },
  },
  // Only ever shown, never typed.
  selectors: { format: (v) => v.join('\n') },
  hex: { format: String },
};
