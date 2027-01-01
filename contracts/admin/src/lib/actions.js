// Every operation the panel offers: its form, its hard bounds, its current values and its warnings.
// Bounds come from the contracts' own public constants (state.consts); the contract always has the last word.
import { ABI, CONTRACT_NAMES, DELAYED_ROLES, PAUSABLE, RESTRICTED, ROLE, decodeCall, encode, selectorOf, signatureOf } from './contracts.js';
import { OPS, PUBLIC_ROLE, TIERS, TYPES, roleKey, roleLabel } from './types.js';
import { InputError, MAX_U64, formatDecimal, formatDuration, formatTime } from './units.js';

export const ACTIONS = new Map();
/**
 * args: [key, label, type, { help }] in ABI order unless build/explode map them.
 * bounds(state, values): { key: [min, max] }        check(values, state, now): throws InputError
 * current(values, ctx): { key: value } before the change; ctx = { read(contract, fn, args), account }
 */
function define(contract, fn, def) {
  const id = `${contract}.${def.alias ?? fn}`;
  ACTIONS.set(id, { id, contract, fn, args: [], build: (v) => def.args?.map(([k]) => v[k]) ?? [], explode: (a) => a, ...def });
}

// ---- pause ----
export const PAUSE_EFFECT = {
  PetGateway: ['所有代付操作停止：动作、转账、赎回、领奖、授权都不能走网关。', '用户仍可自己直接向储备池赎回。'],
  ReservePool: ['停止存入和铸造 pbUSD。', '赎回不受影响，合约不允许暂停赎回。'],
  GasTank: ['停止给中继报销 gas，代付操作会全部失败。', '提取余额和改上限不受影响。'],
  AccountPolicy: ['只停普通用户的动作。', 'VIP 用户可以继续，黑名单照常生效。'],
  ResultOracle: ['不再接收新的比赛结果。', '已提交的结果照常走完挑战期，仍可否决。'],
  PrizePool: ['停止领奖。', '注资不受影响，奖金留在合约里。'],
};
for (const c of PAUSABLE) {
  const effect = PAUSE_EFFECT[c] ?? ['停止这个模块的写操作。'];
  const current = async (_, { read }) => ({ paused: await read(c, 'paused') });
  const danger = { phrase: c };
  define(c, 'pause', { title: `暂停 ${c}`, verb: '暂停', intro: effect.join(''), danger, current, outcome: { paused: true } });
  define(c, 'unpause', { title: `解除暂停 ${c}`, verb: '解除暂停', intro: '恢复这个模块的全部功能。请先确认导致暂停的问题已经解决。', danger, current, outcome: { paused: false } });
}

// ---- PetAccessManager ----
const M = 'PetAccessManager';
const accessOf = async (v, { read }) => {
  const [since, delay] = await read(M, 'getAccess', [BigInt(v.roleId), v.account]);
  return { member: since !== 0, executionDelay: since === 0 ? undefined : BigInt(delay) };
};
define(M, 'grantRole', {
  title: '授予角色', verb: '授予角色',
  intro: '对已有这个角色的地址再次授予，会改成新的执行延时；改短要等新旧差值过后才生效。',
  args: [['roleId', '角色', 'role'], ['account', '授予给', 'address'], ['executionDelay', '执行延时', 'duration', { help: '这个地址每次使用该角色时，要先排队多久。0 表示立即执行。' }]],
  bounds: (s, v) => ({ executionDelay: [DELAYED_ROLES.has(Number(v.roleId)) ? s.consts.minDelay : 0n, 30n * 86400n] }),
  check: (v) => { if (Number(v.roleId) === ROLE.GATEWAY) return '网关角色能调用所有模块。只授予新的 PetGateway 合约地址，然后撤销旧网关。'; },
  current: async (v, ctx) => { const a = await accessOf(v, ctx); return { executionDelay: a.executionDelay, member: a.member }; },
  outcome: { member: true },
  danger: (v) => (Number(v.roleId) === ROLE.ADMIN ? { phrase: 'ADMIN', text: '总管理员能改整个系统的权限。移交分两步：先授予新地址，再由新地址撤销旧地址。' }
    : Number(v.roleId) === ROLE.GATEWAY ? { phrase: 'GATEWAY', text: '网关角色能扣用户的费用、动用 gas tank。地址错了会立刻造成损失。' } : null),
});
define(M, 'revokeRole', {
  title: '撤销角色', verb: '撤销角色', intro: '该地址会失去这个角色，它已经排队但没执行的操作也会失效。',
  args: [['roleId', '角色', 'role'], ['account', '从谁撤销', 'address']],
  check: (v, s) => { if (Number(v.roleId) === ROLE.ADMIN && s.adminCount <= 1n) throw new InputError('这是最后一位总管理员，合约不允许撤销。请先授予另一个地址。'); },
  current: async (v, ctx) => ({ member: (await accessOf(v, ctx)).member }), outcome: { member: false },
  danger: (v) => ([ROLE.ADMIN, ROLE.GATEWAY, ROLE.GUARDIAN].includes(Number(v.roleId)) ? { phrase: roleKey(v.roleId), text: '撤销后要再等一次延时才能加回来。' } : null),
});
define(M, 'renounceRole', {
  title: '放弃自己的角色', verb: '放弃角色', intro: '立即生效，没有延时，也不能取消。', open: true,
  args: [['roleId', '角色', 'role'], ['account', '我的地址', 'address']],
  check: (v, s) => { if (Number(v.roleId) === ROLE.ADMIN && s.adminCount <= 1n) throw new InputError('你是最后一位总管理员，不能放弃。'); },
  current: async (v, ctx) => ({ member: (await accessOf(v, ctx)).member }), outcome: { member: false },
  danger: (v) => ({ phrase: roleKey(v.roleId) ?? 'CONFIRM', text: '放弃后只能由总管理员重新授予。' }),
});
define(M, 'labelRole', {
  title: '给角色写标签', verb: '写标签', intro: '只是一条链上备注，不影响权限。', advanced: true,
  args: [['roleId', '角色', 'role'], ['label', '标签', 'label']],
  check: (v) => { if (Number(v.roleId) === ROLE.ADMIN) throw new InputError('总管理员是内置角色，不能写标签'); },
});
define(M, 'setGrantDelay', {
  title: '角色授予后的生效等待', verb: '修改等待时间', advanced: true,
  intro: '以后授予这个角色时，新成员要等这么久才真正拥有角色。改短至少要等 5 天才生效。',
  args: [['roleId', '角色', 'role'], ['newDelay', '生效等待', 'duration']], bounds: () => ({ newDelay: [0n, 30n * 86400n] }),
  current: async (v, { read }) => ({ newDelay: BigInt(await read(M, 'getRoleGrantDelay', [BigInt(v.roleId)])) }),
});
define(M, 'setRoleAdmin', {
  title: '更换角色的管理者', verb: '更换管理者', advanced: true,
  intro: '决定哪个角色能授予和撤销它。部署时全部归总管理员，一般不要改。',
  args: [['roleId', '角色', 'role'], ['admin', '由谁管理', 'role']],
  check: (v) => { if (Number(v.roleId) === ROLE.ADMIN) throw new InputError('总管理员是内置角色，不能改'); },
  current: async (v, { read }) => ({ admin: await read(M, 'getRoleAdmin', [BigInt(v.roleId)]) }),
  danger: { phrase: 'setRoleAdmin', text: '改错后，别的角色就能自行发放这个角色。' },
});
const CONTRACT_OPTIONS = Object.keys(RESTRICTED).filter((n) => n !== M);
TYPES.target = { input: 'target', options: CONTRACT_OPTIONS.map((n) => [n, n]), format: String, text: String, isAddress: true };
define(M, 'setTargetClosed', {
  title: '封锁或恢复整个合约', verb: '提交', advanced: true,
  intro: '封锁后，任何角色都不能调用这个合约的受限功能，网关也不行。比暂停更彻底，恢复同样要排队。',
  args: [['target', '合约', 'target'], ['closed', '封锁', 'bool']],
  current: async (v, { read }) => ({ closed: await read(M, 'isTargetClosed', [v.target]) }),
  danger: { phrase: 'setTargetClosed', text: '封锁 IntentVerifier、AccountPolicy、GasTank 或 ActionLedger 会让所有代付操作失败。' },
});
define(M, 'setTargetAdminDelay', {
  title: '改合约权限的额外延时', verb: '修改延时', advanced: true,
  intro: '改动这个合约的权限设置时，至少要排队这么久。改短至少要等 5 天才生效。',
  args: [['target', '合约', 'target'], ['newDelay', '额外延时', 'duration']], bounds: () => ({ newDelay: [0n, 30n * 86400n] }),
  current: async (v, { read }) => ({ newDelay: BigInt(await read(M, 'getTargetAdminDelay', [v.target])) }),
});
TYPES.fnlist = {
  input: 'fnlist', unit: '',
  parse: (t) => {
    const [contract, fn] = String(t).split('.');
    if (!RESTRICTED[contract]?.includes(fn)) throw new InputError('请选择一个功能');
    return [selectorOf(contract, fn)];
  },
  format: (v) => v.map((sel) => {
    const names = Object.entries(RESTRICTED).flatMap(([c, fns]) => fns.filter((f) => selectorOf(c, f) === sel).map((f) => f));
    return `${[...new Set(names)][0] ?? '未知功能'}（${sel}）`;
  }).join('\n'),
  text: String,
  options: CONTRACT_OPTIONS.flatMap((c) => RESTRICTED[c].map((f) => [`${c}.${f}`, `${c}.${f}`])),
};
define(M, 'setTargetFunctionRole', {
  title: '改变某个功能归哪个角色', verb: '修改归属', advanced: true,
  intro: '改变合约里某个受限功能由哪个角色调用。部署脚本已按设计配好，一般不要改。',
  args: [['target', '合约', 'target'], ['selectors', '功能', 'fnlist'], ['roleId', '归哪个角色', 'role']],
  check: (v, s) => {
    const name = CONTRACT_NAMES.find((n) => s.addresses[n] === v.target);
    if (v.selectors && !RESTRICTED[name]?.some((f) => selectorOf(name, f) === v.selectors[0])) throw new InputError('选的功能不在这个合约里');
  },
  current: async (v, { read }) => ({ roleId: v.selectors.length === 1 ? await read(M, 'getTargetFunctionRole', [v.target, v.selectors[0]]) : undefined }),
  danger: { phrase: 'setTargetFunctionRole', text: '改错会让不该有权限的地址动用资金，或让系统停摆。' },
});
// Decoded when it shows up in the queue, never offered: see README, "Not reachable".
define(M, 'updateAuthority', {
  title: '更换合约的权限合约', hidden: true, args: [['target', '合约', 'target'], ['newAuthority', '新的权限合约', 'address']],
  current: async () => ({}), danger: { phrase: 'updateAuthority', text: '执行后这个合约脱离现在的权限表，本面板将停用写操作。如果不是计划内的迁移，请立即取消。' },
});
define(M, 'setRoleGuardian', { title: '更换角色的守护者', hidden: true, args: [['roleId', '角色', 'role'], ['guardian', '守护者', 'role']] });

// ---- ReservePool ----
const limitArgs = [['mintLimit', '铸造限额（24 小时）', 'pbusd', { help: '单次最多用掉一半。' }], ['redeemLimit', '赎回限额（24 小时）', 'pbusd', { help: '合约规定不能低于下限，用户总能赎回。' }]];
const poolLimits = async (_, { read }) => ({ mintLimit: await read('ReservePool', 'mintLimit'), redeemLimit: await read('ReservePool', 'redeemLimit') });
const limitsInitial = (s) => ({ mintLimit: s.pool.mintLimit, redeemLimit: s.pool.redeemLimit });
define('ReservePool', 'setRedeemFee', {
  title: '赎回手续费', verb: '修改手续费', args: [['redeemFeeBps', '手续费', 'percent']],
  bounds: (s) => ({ redeemFeeBps: [0n, s.consts.MAX_REDEEM_FEE_BPS] }), initial: (s) => ({ redeemFeeBps: s.pool.redeemFeeBps }),
  current: async (_, { read }) => ({ redeemFeeBps: await read('ReservePool', 'redeemFeeBps') }),
});
define('ReservePool', 'lowerLimits', {
  title: '调低铸造和赎回限额', verb: '调低限额', args: limitArgs, current: poolLimits, initial: limitsInitial,
  bounds: (s) => ({ mintLimit: [0n, s.pool.mintLimit], redeemLimit: [s.consts.MIN_REDEEM_LIMIT, s.pool.redeemLimit] }),
});
define('ReservePool', 'raiseLimits', {
  title: '调高铸造和赎回限额', verb: '调高限额', args: limitArgs, current: poolLimits, initial: limitsInitial,
  bounds: (s) => ({ mintLimit: [s.pool.mintLimit, s.consts.MAX_MINT_LIMIT], redeemLimit: [s.pool.redeemLimit, s.consts.MAX_REDEEM_LIMIT] }),
});

// ---- Treasury and GasTank ----
define('Treasury', 'withdraw', {
  title: '从国库提取 pbUSD', verb: '提取', args: [['to', '收款地址', 'address'], ['amount', '金额', 'pbusd']],
  bounds: (s) => ({ amount: [1n, s.treasuryBalance] }), danger: { phrase: 'Treasury', text: '转出后无法追回，请核对收款地址的每一位。' },
});
define('GasTank', 'setLimits', {
  title: 'Gas tank 上限和预算', verb: '修改上限',
  args: [['maxGasPrice', 'gas 单价上限', 'gwei'], ['maxPerTx', '单笔报销上限', 'tao'], ['dailyBudget', '每日总预算', 'tao'],
    ['dailyFreeBudget', '每日免费预算', 'tao', { help: '包含在总预算里，不能超过总预算。剩余低于单笔报销上限时，免费动作就停止。' }]],
  build: (v) => [{ maxGasPrice: v.maxGasPrice, maxPerTx: v.maxPerTx, dailyBudget: v.dailyBudget, dailyFreeBudget: v.dailyFreeBudget }],
  explode: ([l]) => [l.maxGasPrice, l.maxPerTx, l.dailyBudget, l.dailyFreeBudget],
  initial: (s) => ({ ...s.tank.limits }),
  bounds: (s, v) => ({ maxGasPrice: [1n, s.consts.MAX_GAS_PRICE], maxPerTx: [1n, s.consts.MAX_PER_TX], dailyBudget: [0n, s.consts.MAX_DAILY_BUDGET],
    dailyFreeBudget: [0n, v.dailyBudget ?? s.consts.MAX_DAILY_BUDGET] }),
  current: async (_, { read }) => ({ ...await read('GasTank', 'limits') }),
});
const wholeUnits = (v, s) => { if (v.amount !== undefined && v.amount % s.consts.UNIT !== 0n) throw new InputError('链上 TAO 最多 9 位小数'); };
define('GasTank', 'withdraw', {
  title: '从 gas tank 提取 TAO', verb: '提取', intro: 'TAO 只会打到执行这笔操作的账户，不能指定别的收款人。',
  args: [['amount', '金额', 'tao']], bounds: (s) => ({ amount: [s.consts.UNIT, s.tank.balance] }), check: wholeUnits,
  danger: { phrase: 'GasTank', text: '余额不足时代付操作会失败。' },
});
define('GasTank', null, {
  alias: 'fund', title: '给 gas tank 充值', verb: '充值', open: true, intro: '任何账户都能充值。充进去的 TAO 只有 Gas 管理角色能提取。',
  args: [['amount', '金额', 'tao']], bounds: (s) => ({ amount: [s.consts.UNIT, 2n ** 96n] }), check: wholeUnits, value: (v) => v.amount,
});

// ---- AccountPolicy ----
define('AccountPolicy', 'blacklist', {
  title: '加入黑名单', verb: '加入黑名单', intro: '该地址不能做动作、铸造、赎回、领奖，也不能转出或收到 pbUSD。余额只是冻结，不会被没收。',
  args: [['account', '地址', 'address'], ['reason', '原因', 'reason']],
  current: async (v, { read }) => ({ blocked: await read('AccountPolicy', 'isBlacklisted', [v.account]) }), outcome: { blocked: true },
});
define('AccountPolicy', 'unblacklist', {
  title: '移出黑名单', verb: '移出黑名单', intro: '立即恢复该地址的全部操作，余额原样可用。',
  args: [['account', '地址', 'address'], ['reason', '原因', 'reason']],
  current: async (v, { read }) => ({ blocked: await read('AccountPolicy', 'isBlacklisted', [v.account]) }), outcome: { blocked: false },
});
define('AccountPolicy', 'protect', {
  title: '设为受保护的系统合约', verb: '设为受保护', advanced: true, intro: '受保护的地址永远不能被拉黑，设定后无法撤回。只用于系统合约，例如新部署的网关。',
  args: [['accounts', '合约地址', 'addresses']],
  current: async (v, { read }) => ({ isProtected: (await Promise.all(v.accounts.map((a) => read('AccountPolicy', 'isProtected', [a])))).every(Boolean) }), outcome: { isProtected: true },
  danger: { phrase: 'protect', text: '无法撤回。' },
});
const vipOf = async (v, { read }) => { const [tier, expiry] = await read('AccountPolicy', 'vipOf', [v.account]); return { tier, expiry: BigInt(expiry) }; };
define('AccountPolicy', 'setVip', {
  title: '设置 VIP', verb: '设置 VIP',
  intro: 'VIP 有更多免费动作和费用折扣。VIP 不能绕过签名、储备、预算、铸造限额、黑名单和赛果校验，也不是管理员。',
  args: [['account', '地址', 'address'], ['tier', '等级', 'tier', { help: '选“普通用户”即移出 VIP。' }], ['expiry', '到期时间', 'time']],
  check: (v, s, now) => {
    if (v.tier === 0 && v.expiry !== undefined && v.expiry !== 0n) throw new InputError('移出 VIP 时不需要到期时间');
    if (v.tier && v.expiry !== undefined && v.expiry <= now) throw new InputError('到期时间必须晚于链上当前时间');
  },
  current: vipOf,
});
define('AccountPolicy', 'setTier', {
  title: '等级权益', verb: '修改权益',
  args: [['tier', '等级', 'tier'], ['freePerDay', '每日免费次数', 'count'], ['actionsPerDay', '每日动作上限', 'count'], ['discountBps', '费用折扣', 'percent', { help: '100% 表示全免；今日免费预算用完后仍按 gas 成本收费。普通用户固定为 0%。' }]],
  build: (v) => [v.tier, { freePerDay: v.freePerDay, actionsPerDay: v.actionsPerDay, discountBps: v.discountBps }],
  explode: ([tier, c]) => [tier, c.freePerDay, c.actionsPerDay, c.discountBps],
  bounds: (s, v) => ({ freePerDay: [0n, s.consts.MAX_FREE_PER_DAY], actionsPerDay: [1n, s.consts.MAX_ACTIONS_PER_DAY], discountBps: [0n, v.tier === 0 ? 0n : 10_000n] }),
  initial: (s, v) => ({ ...(s.policy.tiers[v.tier ?? 1]) }), reinit: 'tier',
  current: async (v, { read }) => ({ ...await read('AccountPolicy', 'tierConfig', [v.tier]) }),
});
define('AccountPolicy', 'setMinInterval', {
  title: '普通用户两次动作的最短间隔', verb: '修改间隔', intro: 'VIP 不受这个间隔限制。',
  args: [['minInterval', '最短间隔', 'duration']], bounds: (s) => ({ minInterval: [0n, s.consts.MAX_MIN_INTERVAL] }), initial: (s) => ({ minInterval: s.policy.minInterval }),
  current: async (_, { read }) => ({ minInterval: await read('AccountPolicy', 'minInterval') }),
});

// ---- FeeOracle ----
export function rateBounds(s) {
  const step = (s.oracle.rate * s.consts.MAX_RATE_CHANGE_BPS) / 10_000n;
  const lo = s.oracle.rate - step;
  const hi = s.oracle.rate + step;
  return [lo > s.consts.MIN_RATE ? lo : s.consts.MIN_RATE, hi < s.consts.MAX_RATE ? hi : s.consts.MAX_RATE];
}
define('FeeOracle', 'setRate', {
  title: 'TAO 汇率', verb: '更新汇率', intro: '价格没变也要定期更新：汇率超过 24 小时没更新，收费操作会被拒绝。',
  args: [['rate', '1 TAO 等于', 'rate']], bounds: (s) => ({ rate: rateBounds(s) }), initial: (s) => ({ rate: s.oracle.rate }),
  check: (_, s, now) => {
    const next = s.oracle.rateUpdatedAt + s.consts.MIN_RATE_INTERVAL;
    if (now < next) throw new InputError(`两次更新至少隔 ${formatDuration(s.consts.MIN_RATE_INTERVAL)}，${formatTime(next)} 之后才能再改`);
  },
  current: async (_, { read }) => ({ rate: await read('FeeOracle', 'rate') }), sameIsFine: true,
});
define('FeeOracle', 'setPrice', {
  title: '动作价格', verb: '修改价格', intro: '用户实际付的费用是“这里的价格”和“gas 成本加价后”两者中较大的一个。',
  args: [['op', '动作', 'op'], ['price', '价格', 'pbusd'], ['freeEligible', '可用免费次数', 'bool']],
  bounds: (s) => ({ price: [0n, s.consts.MAX_PRICE] }), reinit: 'op',
  initial: (s, v) => ({ price: s.oracle.prices[v.op ?? 0].price, freeEligible: s.oracle.prices[v.op ?? 0].free }),
  check: (v) => { if (v.op >= OPS.length) throw new InputError('没有这个动作'); },
  current: async (v, { read }) => { const [price, freeEligible] = await read('FeeOracle', 'priceOf', [v.op]); return { price, freeEligible }; },
});
define('FeeOracle', 'setMarkup', {
  title: 'Gas 成本加价', verb: '修改加价', args: [['markupBps', '加价', 'percent']], bounds: (s) => ({ markupBps: [0n, s.consts.MAX_MARKUP_BPS] }),
  initial: (s) => ({ markupBps: s.oracle.markupBps }), current: async (_, { read }) => ({ markupBps: await read('FeeOracle', 'markupBps') }),
});

// ---- PetGateway ----
define('PetGateway', 'setGasOverheads', {
  title: '报销时补算的 gas 开销', verb: '修改开销', intro: '合约量不到的那部分 gas。设高了中继多拿钱，设低了中继亏钱。',
  args: [['base', '每次调用', 'gas'], ['paid', '收费时另加', 'gas'], ['session', '会话密钥签名时另加', 'gas']],
  bounds: (s) => { const b = [0n, s.consts.MAX_GAS_OVERHEAD]; return { base: b, paid: b, session: b }; }, initial: (s) => ({ ...s.overheads }),
  current: async (_, { read }) => { const [base, paid, session] = await read('PetGateway', 'gasOverheads'); return { base, paid, session }; },
});

// ---- ResultOracle and PrizePool ----
define('ResultOracle', 'veto', {
  title: '否决比赛结果', verb: '否决', intro: '只能在挑战期内否决。否决后，同一轮可以提交另一个结果，但这个结果永远不能再提交。',
  args: [['round', '轮次', 'count'], ['reason', '原因', 'reason']], danger: { phrase: 'veto', text: '否决不能撤回。' },
  current: async (v, { read }) => { const r = await read('ResultOracle', 'resultOf', [v.round]); return { root: r.finalAt ? r.root : undefined, total: r.finalAt ? r.total : undefined }; },
  extra: [['root', '被否决的 Merkle root', 'hex'], ['total', '该结果的奖金总额', 'pbusd']],
});
define('ResultOracle', 'setValidators', {
  title: '更换验证者集合', verb: '更换验证者', intro: '整组替换，不是追加。地址会自动按从小到大排序。对已提交的结果没有影响。',
  args: [['validators', '全部验证者', 'addresses'], ['threshold', '签名门槛', 'count']],
  bounds: (s, v) => { const n = BigInt(v.validators?.length ?? Number(s.consts.MAX_VALIDATORS)); return { threshold: [n / 2n + 1n > 2n ? n / 2n + 1n : 2n, n] }; },
  check: (v, s) => {
    if (v.validators && v.validators.length < 2) throw new InputError('至少要有 2 个验证者');
    if (v.validators && BigInt(v.validators.length) > s.consts.MAX_VALIDATORS) throw new InputError(`最多 ${s.consts.MAX_VALIDATORS} 个验证者`);
  },
  initial: (s) => ({ validators: s.validators ?? undefined, threshold: s.results.threshold }),
  current: async (_, { read, state }) => ({ validators: state.validators ?? undefined, threshold: await read('ResultOracle', 'threshold') }),
  danger: { phrase: 'setValidators', text: '这组人决定奖金发给谁。' },
});
define('ResultOracle', 'setChallengePeriod', {
  title: '挑战期', verb: '修改挑战期', intro: '只影响之后提交的结果。', args: [['challengePeriod', '时长', 'duration']],
  bounds: (s) => ({ challengePeriod: [s.consts.MIN_CHALLENGE_PERIOD, s.consts.MAX_CHALLENGE_PERIOD] }), initial: (s) => ({ challengePeriod: s.results.challengePeriod }),
  current: async (_, { read }) => ({ challengePeriod: await read('ResultOracle', 'challengePeriod') }),
});
define('PrizePool', 'fund', {
  title: '给奖池注资', verb: '注资', open: true, intro: '从你的账户转入 pbUSD。没有任何角色能把奖金提走，只能由获奖者领取。',
  args: [['round', '轮次', 'count'], ['amount', '金额', 'pbusd']], bounds: () => ({ amount: [1n, 2n ** 96n], round: [0n, 2n ** 96n] }),
  current: async (v, { read }) => ({ funded: await read('PrizePool', 'funded', [v.round]) }),
  after: (v, old) => ({ funded: old.funded + v.amount }),
  extra: [['funded', '该轮已注资', 'pbusd']],
  // Exact approval first, when it is missing.
  prerequisite: async (v, { read, account, addresses }) => (await read('PbUSD', 'allowance', [account, addresses.PrizePool]) >= v.amount ? null
    : { id: 'PbUSD.approve', values: { spender: addresses.PrizePool, amount: v.amount }, text: `奖池还没有获准动用你的 pbUSD，先授权 ${formatDecimal(v.amount, 6)} pbUSD。` }),
});
define('PbUSD', 'approve', {
  title: '授权奖池使用 pbUSD', verb: '授权', open: true, helper: true, intro: '只授权这次要注资的数量。', args: [['spender', '授权给', 'address'], ['amount', '最多可用', 'pbusd']],
  check: (v, s) => { if (v.spender && v.spender !== s.addresses.PrizePool) throw new InputError('本面板只向奖池授权'); },
  current: async (v, { read, account }) => ({ amount: await read('PbUSD', 'allowance', [account, v.spender]) }),
});

const OUTCOME_LABEL = { paused: ['状态', (v) => (v ? '已暂停' : '运行中')], member: ['拥有这个角色', (v) => (v ? '是' : '否')],
  blocked: ['黑名单', (v) => (v ? '已拉黑' : '不在名单')], isProtected: ['受保护', (v) => (v ? '是' : '否')] };

export const actionOf = (contract, fn) => ACTIONS.get(`${contract}.${fn}`) ?? null;
export const dangerOf = (action, values) => (typeof action?.danger === 'function' ? action.danger(values) : action?.danger) ?? null;

/** Inclusive bounds of one field as text, or null. */
export function boundsText(type, [min, max]) {
  const f = TYPES[type].format;
  if (max >= 2n ** 96n) return min > 1n ? `至少 ${f(min)}` : min === 1n ? '大于 0' : null;
  if (min === max) return `只能是 ${f(min)}`;
  return min === 1n && TYPES[type].decimals ? `大于 0，最多 ${f(max)}` : `${f(min)} 到 ${f(max)}`;
}

/**
 * Typed text -> exact values. Returns { values, errors: { key|_form: text }, notes }.
 * `text` maps a field key to what the control holds.
 */
export function readForm(action, text, state, now) {
  const values = {};
  const errors = {};
  const notes = [];
  for (const [key, , type] of action.args) {
    if (action.id === 'AccountPolicy.setVip' && key === 'expiry' && Number(text.tier) === 0) { values.expiry = 0n; continue; }
    try { values[key] = type === 'target' ? state.addresses[text[key]] ?? (() => { throw new InputError('请选择一个合约'); })() : TYPES[type].parse(text[key] ?? ''); } catch (e) {
      if (!(e instanceof InputError)) throw e;
      errors[key] = e.message;
    }
  }
  const bounds = action.bounds?.(state, values) ?? {};
  for (const [key, , type] of action.args) {
    const b = bounds[key];
    if (!b || errors[key] || values[key] === undefined) continue;
    const v = BigInt(values[key]);
    if (v < b[0] || v > b[1]) errors[key] = b[1] < b[0] ? '现在没有可用的数额' : `超出允许范围：${boundsText(type, b) ?? ''}`;
  }
  try { const note = action.check?.(values, state, now); if (note) notes.push(note); } catch (e) {
    if (!(e instanceof InputError)) throw e;
    errors._form = e.message;
  }
  return { values, errors, notes, bounds, ok: Object.keys(errors).length === 0 };
}

export const buildCall = (action, values) => (action.fn === null ? '0x' : encode(action.contract, action.fn, action.build(values)));

const same = (a, b) => JSON.stringify(a, (_, v) => (typeof v === 'bigint' || typeof v === 'number' ? String(v) : v)) === JSON.stringify(b, (_, v) => (typeof v === 'bigint' || typeof v === 'number' ? String(v) : v));

/**
 * What calldata really says, decoded from the bytes that will be signed (not from the form).
 * rows: { key, label, value, text, isAddress }
 */
export function describeCall(addresses, target, data, value = 0n) {
  const base = { address: target, data, value };
  if (data === '0x' && addresses.GasTank === target) {
    const action = ACTIONS.get('GasTank.fund');
    return { ...base, contract: 'GasTank', fn: 'receive', signature: '直接转账 TAO', title: action.title, action, values: { amount: value }, known: true,
      rows: [{ key: 'amount', label: '金额', value, text: TYPES.tao.format(value) }] };
  }
  const { contract, fn, args } = decodeCall(addresses, target, data);
  if (!fn) {
    return { ...base, contract, fn: null, signature: data.slice(0, 10), title: '无法识别的调用', action: null, values: {}, known: false,
      rows: [{ key: 'data', label: '原始数据', value: data, text: data }] };
  }
  const action = actionOf(contract, fn);
  const signature = signatureOf(contract, fn);
  if (!action) {
    const inputs = ABI[contract].find((e) => e.type === 'function' && e.name === fn).inputs;
    return { ...base, contract, fn, signature, title: `${contract}.${fn}`, action: null, values: {}, known: false,
      rows: args.map((v, i) => ({ key: inputs[i].name, label: inputs[i].name || `参数 ${i + 1}`, value: v, text: JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? String(x) : x)) })) };
  }
  const flat = action.explode(args);
  const values = Object.fromEntries(action.args.map(([k], i) => [k, flat[i]]));
  const rows = action.args.map(([key, label, type], i) => {
    const v = flat[i];
    let text = key === 'expiry' && BigInt(v) === 0n ? '无' : TYPES[type].format(v);
    const name = TYPES[type].isAddress && typeof v === 'string' ? CONTRACT_NAMES.find((n) => addresses[n] === v) : null;
    if (name) text = `${v}\n${name} 合约`;
    return { key, label, type, value: v, text, isAddress: Boolean(TYPES[type].isAddress) };
  });
  return { ...base, contract, fn, signature, title: action.title, action, values, rows, known: true };
}

/** Joins the decoded arguments with the values on chain now: [{ label, before, after, changed }]. */
export function diffRows(call, old) {
  const { action, values } = call;
  const rows = call.rows.map((r) => {
    const has = old && r.key in old && old[r.key] !== undefined;
    return { ...r, before: has ? (r.key === 'expiry' && BigInt(old[r.key]) === 0n ? '无' : TYPES[r.type].format(old[r.key])) : old && r.key in old ? '无' : null, after: r.text, changed: has ? !same(old[r.key], r.value) : null };
  });
  if (!action || !old) return rows;
  for (const [key, next] of Object.entries(action.outcome ?? {})) {
    const [label, f] = OUTCOME_LABEL[key];
    rows.push({ key, label, before: f(old[key]), after: f(next), changed: old[key] !== next });
  }
  const after = action.after?.(values, old) ?? {};
  for (const [key, label, type] of action.extra ?? []) {
    rows.push({ key, label, before: old[key] === undefined ? null : TYPES[type].format(old[key]), after: key in after ? TYPES[type].format(after[key]) : '作废', changed: true });
  }
  return rows;
}
/** True when executing would leave everything as it is. */
export const isNoop = (rows) => rows.some((r) => r.changed !== null) && rows.every((r) => r.changed !== true);

export const offeredActions = (contract) => [...ACTIONS.values()].filter((a) => a.contract === contract && !a.hidden);
export { PUBLIC_ROLE, TIERS, MAX_U64 };
