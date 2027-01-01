// Admin events as sentences.
import { PARAMETERS } from './errors.js';
import { describeCall } from './actions.js';
import { RESTRICTED, selectorOf } from './contracts.js';
import { OPS, TIERS, TYPES, roleLabel } from './types.js';
import { bytes32Text, formatDecimal, formatDuration, formatReason, formatTime, shortHash } from './units.js';

const usd = TYPES.pbusd.format;
const tao = TYPES.tao.format;
const pct = TYPES.percent.format;
const arrow = (a, b) => (a === b ? `保持 ${b}` : `${a} 改为 ${b}`);
const fnName = (sel) => Object.entries(RESTRICTED).flatMap(([c, l]) => (c === 'PetAccessManager' ? [] : l.filter((f) => selectorOf(c, f) === sel)))[0] ?? sel;
const op = (id) => `操作编号 ${shortHash(id)}`;

/** name -> (args, { addresses, contract }) => { title, detail, who, account }. `who` is the operator, `account` the subject. */
export const EVENT_TEXT = {
  RoleGranted: (a) => ({ title: a.newMember ? '授予角色' : '修改角色延时', detail: `${roleLabel(a.roleId)}，${BigInt(a.delay) === 0n ? '没有延时' : `执行延时 ${formatDuration(a.delay)}`}`, account: a.account }),
  RoleRevoked: (a) => ({ title: '撤销角色', detail: roleLabel(a.roleId), account: a.account }),
  RoleLabel: (a) => ({ title: '角色标签', detail: `${roleLabel(a.roleId)}：${a.label}` }),
  RoleAdminChanged: (a) => ({ title: '更换角色的管理者', detail: `${roleLabel(a.roleId)} 改由 ${roleLabel(a.admin)} 管理` }),
  RoleGrantDelayChanged: (a) => ({ title: '角色生效等待', detail: `${roleLabel(a.roleId)}：${formatDuration(a.delay)}，${formatTime(a.since)} 起` }),
  TargetClosed: (a) => ({ title: a.closed ? '封锁合约' : '恢复合约', detail: '', account: a.target }),
  TargetFunctionRoleUpdated: (a) => ({ title: '功能归属', detail: `${fnName(a.selector)} 归 ${roleLabel(a.roleId)}`, account: a.target }),
  TargetAdminDelayUpdated: (a) => ({ title: '合约权限的额外延时', detail: `${formatDuration(a.delay)}，${formatTime(a.since)} 起`, account: a.target }),
  OperationScheduled: (a, { addresses }) => { const c = describeCall(addresses, a.target, a.data); return { title: '排队', detail: `${c.title}，最早 ${formatTime(a.schedule)} 执行`, who: a.caller }; },
  OperationExecuted: (a) => ({ title: '排队操作已执行', detail: op(a.operationId) }),
  OperationCanceled: (a) => ({ title: '取消排队', detail: op(a.operationId) }),
  ParameterChanged: (a) => {
    const name = bytes32Text(a.name);
    const [label, type] = PARAMETERS[name] ?? [name, 'count'];
    return { title: label, detail: arrow(TYPES[type].format(a.oldValue), TYPES[type].format(a.newValue)), who: a.by };
  },
  Paused: (a, { contract }) => ({ title: `暂停 ${contract}`, detail: '', who: a.account }),
  Unpaused: (a, { contract }) => ({ title: `解除暂停 ${contract}`, detail: '', who: a.account }),
  AuthorityUpdated: (a) => ({ title: '设定权限合约', detail: '', account: a.authority }),
  Withdrawn: (a, { contract }) => ({ title: contract === 'GasTank' ? '从 gas tank 提取' : '从国库提取', detail: contract === 'GasTank' ? tao(a.amount) : usd(a.amount), account: a.to, who: a.by }),
  Blacklisted: (a) => ({ title: '加入黑名单', detail: formatReason(a.reason), account: a.account, who: a.by }),
  Unblacklisted: (a) => ({ title: '移出黑名单', detail: formatReason(a.reason), account: a.account, who: a.by }),
  Protected: (a) => ({ title: '设为受保护', detail: '', account: a.account, who: a.by }),
  VipSet: (a) => ({ title: a.newTier === 0 ? '移出 VIP' : '设置 VIP', account: a.account, who: a.by,
    detail: `${arrow(TIERS[a.oldTier] ?? a.oldTier, TIERS[a.newTier] ?? a.newTier)}${a.newTier ? `，到期 ${formatTime(a.newExpiry)}` : ''}` }),
  TierSet: (a) => ({ title: `${TIERS[a.tier]} 权益`, who: a.by,
    detail: `免费 ${arrow(String(a.oldTier.freePerDay), String(a.newTier.freePerDay))} 次；上限 ${arrow(String(a.oldTier.actionsPerDay), String(a.newTier.actionsPerDay))} 次；折扣 ${arrow(pct(a.oldTier.discountBps), pct(a.newTier.discountBps))}` }),
  RateUpdated: (a) => ({ title: '更新汇率', detail: `${arrow(formatDecimal(a.oldRate, 6), formatDecimal(a.newRate, 6))} pbUSD / TAO`, who: a.by }),
  PriceSet: (a) => ({ title: `${OPS[a.op] ?? a.op} 价格`, detail: `${arrow(usd(a.oldPrice), usd(a.newPrice))}${a.oldFree === a.newFree ? '' : `；免费次数${a.newFree ? '可用' : '不可用'}`}`, who: a.by }),
  Funded: (a) => ({ title: 'gas tank 充值', detail: tao(a.amount), who: a.from }),
  LimitsSet: (a) => ({ title: 'Gas tank 上限', who: a.by,
    detail: [['maxGasPrice', 'gas 单价', 'gwei'], ['maxPerTx', '单笔', 'tao'], ['dailyBudget', '每日', 'tao'], ['dailyFreeBudget', '免费', 'tao']]
      .filter(([k]) => a.oldLimits[k] !== a.newLimits[k]).map(([k, l, t]) => `${l} ${arrow(TYPES[t].format(a.oldLimits[k]), TYPES[t].format(a.newLimits[k]))}`).join('；') || '没有变化' }),
  ValidatorsSet: (a) => ({ title: '更换验证者集合', detail: `${a.validators.length} 人，门槛 ${a.newThreshold}`, who: a.by }),
  ResultSubmitted: (a) => ({ title: `第 ${a.round} 轮提交结果`, detail: `奖金总额 ${usd(a.total)}，${formatTime(a.finalAt)} 最终确定` }),
  ResultVetoed: (a) => ({ title: `第 ${a.round} 轮结果被否决`, detail: formatReason(a.reason), who: a.by }),
  PrizeFunded: (a) => ({ title: `第 ${a.round} 轮注资`, detail: `${usd(a.amount)}，累计 ${usd(a.totalFunded)}`, who: a.sponsor }),
};

/** Newest first. An operation run through AccessManager.execute names the manager; the real operator scheduled it. */
export function describeEvents(logs, addresses) {
  const scheduled = new Map(logs.filter((l) => l.eventName === 'OperationScheduled').map((l) => [`${l.args.operationId}:${l.args.nonce}`, l.args.caller]));
  const operator = new Map(logs.filter((l) => l.eventName === 'OperationExecuted').map((l) => [l.tx, scheduled.get(`${l.args.operationId}:${l.args.nonce}`)]));
  return logs.filter((l) => EVENT_TEXT[l.eventName]).map((l) => {
    const e = EVENT_TEXT[l.eventName](l.args, { addresses, contract: l.contract });
    const who = e.who && e.who !== addresses.PetAccessManager ? e.who : operator.get(l.tx) ?? null;
    return { ...e, who, contract: l.contract, name: l.eventName, block: l.block, index: l.index, tx: l.tx };
  }).reverse();
}
