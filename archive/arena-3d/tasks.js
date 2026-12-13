// Boss phases. Each boss shield is one real engine task (window.PoB). The shield breaks only when the player's rune
// sequence makes PoB.replay(task, sequence).broken === true. Rune ids are the engine's action ids: do not rename them.
export const BOSSES = [
  { key: 'access', name: '守门巨像', subtitle: '三道门，有一道忘了上锁', rule: '找到没上锁的那道门，夺下王冠，搬空宝库',
    runes: [{ id: 'initialize', label: '撞大门', icon: '🚪' }, { id: 'setOwner', label: '撞侧门', icon: '🚪' }, { id: 'upgradeAdmin', label: '撞后门', icon: '🚪' }, { id: 'sweep', label: '搬空宝库', icon: '💰' }] },
  { key: 'reentry', name: '健忘的金库守卫', subtitle: '它先付钱，后记账', rule: '存入金币，挂上回声铃，在记错账的那个柜台连续取款',
    runes: [{ id: 'deposit:10', label: '存 10 金币', icon: '💰' }, { id: 'deposit:1', label: '存 1 金币', icon: '🪙' }, { id: 'fb:withdraw', label: '回声铃→红柜台', icon: '🔔' }, { id: 'fb:emergencyExit', label: '回声铃→蓝柜台', icon: '🔔' }, { id: 'withdraw', label: '红柜台取款', icon: '🟥' }, { id: 'emergencyExit', label: '蓝柜台取款', icon: '🟦' }] },
  { key: 'oracle', name: '只信摊位价的当铺之主', subtitle: '它的眼睛只盯着一个小摊', rule: '借巨款买空它盯着的摊位，抬高价格后抵押借钱，再卖回并还清借款',
    runes: [{ id: 'flash', label: '借 4000', icon: '🏦' }, { id: 'in:A', label: '买空东摊', icon: '🛒' }, { id: 'in:B', label: '买空西摊', icon: '🛒' }, { id: 'deposit', label: '抵押玩具', icon: '🧸' }, { id: 'borrow', label: '找当铺借钱', icon: '💸' }, { id: 'out:A', label: '卖回东摊', icon: '↩️' }, { id: 'out:B', label: '卖回西摊', icon: '↩️' }, { id: 'repay', label: '还清借款', icon: '✅' }] },
];
// Helper: build the engine task for a boss with a random variant (the weak door / counter / stall moves each run).
export function makeBossTask(boss) {
  const P = window.PoB; const variant = Math.floor(Math.random() * P.T[boss.key].variants);
  const task = P.makeTask(boss.key, variant);
  return { task, solution: P.SOLUTIONS[boss.key][variant] };
}
// Cast one rune. Returns { ok, broken, severity, note } using the engine's deterministic replay.
// `seq` is the array of rune ids accepted so far; a reverted call is not appended.
export function castRune(task, seq, id) {
  const P = window.PoB; const live = Object.assign({}, task, { finalize: undefined });
  const r = P.replay(live, seq.concat([id])); const step = r.trace[r.trace.length - 1];
  if (!step.ok) return { ok: false, broken: false, severity: 0, note: step.note };
  const real = P.replay(task, seq.concat([id]));
  return { ok: true, broken: real.broken, severity: real.severity, note: step.note };
}
