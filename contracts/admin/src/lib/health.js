// The warning list of the overview. level: bad (act now) | warn | info.
import { PAUSABLE, ROLE } from './contracts.js';
import { isOpen } from './queue.js';
import { formatDecimal, formatDuration, shortAddress } from './units.js';

const tao = (v) => `${formatDecimal(v, 18, { max: 4 })} TAO`;

export function warnings(state, integrity, derived) {
  const out = [];
  const add = (level, text, page) => out.push({ level, text, page });
  const now = state.head.timestamp;
  integrity.problems.forEach((p) => add('bad', p, 'overview'));
  Object.entries(integrity.closed ?? {}).forEach(([n, c]) => { if (c) add('bad', `${n} 已被封锁，受限功能全部不可用`, 'params'); });

  if (state.pool.reserves < state.supply) add('bad', `储备不足，少 ${formatDecimal(state.supply - state.pool.reserves, 6)}。请暂停储备池并查明原因`, 'emergency');
  for (const n of PAUSABLE) if (state.paused[n]) add('warn', `${n} 已暂停`, 'emergency');

  const age = now - state.oracle.rateUpdatedAt;
  const max = state.consts.MAX_RATE_AGE;
  if (age > max) add('bad', `汇率已过期（${formatDuration(age / 3600n * 3600n)}没更新），收费操作会被拒绝`, 'params');
  else if (age * 4n > max * 3n) add('warn', `汇率还有 ${formatDuration((max - age) / 60n * 60n)}过期`, 'params');

  const { balance, limits, left } = state.tank;
  if (balance < limits.maxPerTx) add('bad', `gas tank 只剩 ${tao(balance)}，不够一笔最高报销`, 'funds');
  else if (balance < limits.dailyBudget) add('warn', `gas tank 余额 ${tao(balance)}，不够一天的预算`, 'funds');
  const used = limits.dailyBudget - left.total;
  if (limits.dailyBudget > 0n && left.total < limits.maxPerTx) add('bad', '今日报销预算已用完，UTC 零点恢复', 'funds');
  else if (used * 5n > limits.dailyBudget * 4n) add('warn', '今日报销预算已用超过八成', 'funds');
  if (limits.dailyFreeBudget > 0n && left.free < limits.maxPerTx) add('warn', '今日免费预算已用完，用户要付费才能继续', 'funds');
  if (state.pool.mintAvailable * 10n < state.pool.mintLimit / 2n) add('warn', '铸造额度快用完', 'params');
  if (state.pool.redeemAvailable * 10n < state.pool.redeemLimit / 2n) add('warn', '赎回额度快用完', 'params');

  if (!derived) return out;
  const open = derived.queue.filter(isOpen);
  const ready = open.filter((e) => e.status === 'ready').length;
  if (ready) add('info', `${ready} 个排队操作可以执行了`, 'queue');
  if (open.length - ready) add('info', `${open.length - ready} 个操作在等待延时`, 'queue');
  if (!derived.relayers.length) add('warn', '没有登记的中继，代付操作无人提交', 'roles');
  for (const r of derived.relayers) if (r.balance < limits.maxPerTx) add('warn', `中继 ${shortAddress(r.account)} 只剩 ${tao(r.balance)}，可能付不起网络费`, 'funds');
  const unfunded = derived.rounds.filter((r) => ['challenge', 'final'].includes(r.status) && r.funded < r.total);
  if (unfunded.length) add('warn', `第 ${unfunded.map((r) => r.round).join('、')} 轮奖金没有注足，获奖者领不了`, 'results');
  if (derived.rounds.some((r) => r.status === 'challenge')) add('info', '有比赛结果处在挑战期，可以复核和否决', 'results');
  const perAccount = new Map();
  for (const h of derived.holders) perAccount.set(h.account, (perAccount.get(h.account) ?? 0) + 1);
  if (derived.holders.filter((h) => h.role === ROLE.GUARDIAN).length === 0) add('bad', '没有守护者，出事时无人能立即暂停', 'roles');
  for (const [a, n] of perAccount) if (n >= 5) add('info', `${shortAddress(a)} 一个地址持有 ${n} 个角色，主网前应分开`, 'roles');
  const order = { bad: 0, warn: 1, info: 2 };
  return out.sort((a, b) => order[a.level] - order[b.level]);
}
