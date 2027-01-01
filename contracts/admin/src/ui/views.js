// The pages. Each one is a function of the app state and returns nodes; all writes open the dialog.
import { ACTIONS, PAUSE_EFFECT, boundsText, describeCall, offeredActions, rateBounds } from '../lib/actions.js';
import { mayUse, requiredRole } from '../lib/access.js';
import { ABI, DELAYED_ROLES, MANAGED, PAUSABLE, RESTRICTED, ROLE } from '../lib/contracts.js';
import { describeEvents } from '../lib/events.js';
import { warnings } from '../lib/health.js';
import { STATUS_TEXT, canCancel, canExecute, isOpen } from '../lib/queue.js';
import { OPS, ROLE_INFO, TIERS, TYPES, roleLabel } from '../lib/types.js';
import { InputError, MAX_U64, formatDecimal, formatDuration, formatReason, formatSpan, formatTime, parseAddress } from '../lib/units.js';
import { addr, button, gauge, h, hash, lamp, section, table } from './dom.js';

const usd = (v) => formatDecimal(v, 6);
const tao = (v, max = 9) => formatDecimal(v, 18, { max });
const ratio = (a, b) => (b === 0n ? 0 : Number((a * 10_000n) / b) / 10_000);
const until = (ts, done) => h('span', { 'data-until': String(ts), 'data-done': done, class: 'num' }, '');

/** A button that opens the write dialog. Disabled without the role: a convenience, the chain decides. */
function act(app, id, { values, locked, label, kind } = {}) {
  const action = ACTIONS.get(id);
  const { session } = app;
  const ok = session.account && mayUse(action, session.roles, app.integrity.fnRoles);
  const need = requiredRole(action, app.integrity.fnRoles);
  const why = !session.account ? '先连接钱包' : !ok ? `需要角色：${roleLabel(need)}` : app.writesBlocked();
  return button(label ?? action.verb, () => app.dialog.start({ id, values, locked }), { class: kind, disabled: Boolean(why), title: why ?? undefined });
}
const roleNote = (app, roleName) => {
  const id = ROLE[roleName];
  const held = app.session.roles.get(id);
  return h('span', { class: `need ${held?.active ? 'held' : ''}` }, `${roleLabel(id)}${held?.active ? '，你有' : ''}`);
};
const waiting = (app, what) => h('p', { class: 'empty', role: 'status' }, app.logsError ? `事件没有读完：${app.logsError}` : `正在读取${what}，已扫描 ${Math.round(app.scan * 100)}%。`);

// ---- overview ----
const DUTY = {
  PetGateway: '入口：把一次签名变成一次原子操作', IntentVerifier: '验证用户签名，防重放', AccountPolicy: '黑名单、VIP 和每日次数', FeeOracle: '汇率和动作价格',
  GasTank: '给中继报销 gas', DelegationRegistry: '会话密钥的授权和额度', ActionLedger: '只追加的动作记录', ReservePool: '储备、铸造和赎回', PbUSD: '系统代币',
  Treasury: '收取的费用', ResultOracle: '比赛结果和验证者', PrizePool: '奖池和领奖', PetAccessManager: '全网唯一的权限表', MockUSD: '测试用储备代币',
};
function overview(app) {
  const { state: s, derived: d, integrity } = app;
  const list = warnings(s, integrity, d);
  const gap = s.pool.reserves - s.supply;
  const { limits, left, balance } = s.tank;
  const used = limits.dailyBudget - left.total;
  const usedFree = limits.dailyFreeBudget - left.free;
  const age = s.head.timestamp - s.oracle.rateUpdatedAt;
  const stale = age > s.consts.MAX_RATE_AGE;
  const reading = {
    PetGateway: null, IntentVerifier: null, DelegationRegistry: null, ActionLedger: null, MockUSD: null,
    AccountPolicy: d && `${d.blacklist.length} 个黑名单，${d.vips.length} 个 VIP`, FeeOracle: `${usd(s.oracle.rate)} pbUSD / TAO`, GasTank: `${tao(balance, 4)} TAO`,
    ReservePool: `${usd(s.pool.reserves)} mUSD`, PbUSD: `${usd(s.supply)} 流通`, Treasury: `${usd(s.treasuryBalance)} pbUSD`,
    ResultOracle: d?.validators ? `${s.results.threshold} / ${d.validators.length} 签名` : `门槛 ${s.results.threshold}`, PrizePool: d && `${d.rounds.length} 轮`,
    PetAccessManager: `${s.adminCount} 位总管理员`,
  };
  const status = (n) => (integrity.closed?.[n] ? lamp('bad', '已封锁') : s.paused[n] ? lamp('warn', '已暂停') : lamp('good', PAUSABLE.includes(n) ? '运行中' : '在线'));
  const node = (n, depth) => h('li', { class: `node d${depth}` }, h('span', { class: 'node-name' }, n), h('span', { class: 'node-duty' }, DUTY[n]), h('span', { class: 'node-read num' }, reading[n] ?? ''), status(n), addr(s.addresses[n]));
  const mid = ['IntentVerifier', 'AccountPolicy', 'FeeOracle', 'DelegationRegistry', 'ActionLedger', 'GasTank', 'ReservePool'];
  return [
    section('需要处理', null, list.length
      ? h('ul', { class: 'alerts' }, list.map((w) => h('li', { class: w.level }, h('span', { class: 'alert-level' }, { bad: '紧急', warn: '注意', info: '提示' }[w.level]), h('span', {}, w.text), w.page !== 'overview' && h('a', { href: `#${w.page}`, 'aria-label': `去处理：${w.text}` }, '去处理'))))
      : h('p', { class: 'empty good' }, d ? '一切正常，没有需要处理的事。' : '读数正常；事件还在扫描。')),
    h('section', { class: `proof ${gap < 0n ? 'broken' : ''}` }, h('h2', {}, gap < 0n ? '储备不够兑付全部 pbUSD' : '每个 pbUSD 都有储备'),
      h('dl', {}, h('dt', {}, '储备'), h('dd', {}, formatFixed(s.pool.reserves)), h('dt', {}, 'pbUSD 流通量'), h('dd', {}, formatFixed(s.supply)),
        h('dt', { class: 'sum' }, gap < 0n ? '缺口' : '多出'), h('dd', { class: 'sum' }, formatFixed(gap)))),
    h('div', { class: 'split' },
      section('合约网络', `网关按顺序调用各模块；所有权限都由 PetAccessManager 决定。`,
        h('ul', { class: 'network' }, node('PetAccessManager', 0), node('PetGateway', 0), mid.map((n) => node(n, 1)), node('PbUSD', 2), node('PrizePool', 1), node('ResultOracle', 2), node('Treasury', 1), node('MockUSD', 0))),
      h('div', {},
        section('今日 gas 预算', null, h('dl', { class: 'readings' },
          h('dt', {}, 'gas tank 余额'), h('dd', {}, `${tao(balance, 6)} TAO`),
          h('dt', {}, '今日已报销'), h('dd', {}, `${tao(used, 6)} / ${tao(limits.dailyBudget)} TAO`, gauge(ratio(used, limits.dailyBudget), '已用预算比例', ratio(used, limits.dailyBudget) > 0.8 ? 'warn' : '')),
          h('dt', {}, '其中免费动作'), h('dd', {}, `${tao(usedFree, 6)} / ${tao(limits.dailyFreeBudget)} TAO`, gauge(ratio(usedFree, limits.dailyFreeBudget), '已用免费预算比例')))),
        section('汇率', null, h('dl', { class: 'readings' },
          h('dt', {}, '1 TAO'), h('dd', {}, `${usd(s.oracle.rate)} pbUSD`),
          h('dt', {}, '上次更新'), h('dd', { class: stale ? 'bad' : '' }, `${formatSpan(age)}前${stale ? '，已过期' : ''}`, gauge(ratio(age, s.consts.MAX_RATE_AGE), '汇率有效期已过去的比例', stale ? 'bad' : '')))),
        section('24 小时限额', '单次最多用一半，随时间恢复。', h('dl', { class: 'readings' },
          h('dt', {}, '现在还能铸造'), h('dd', {}, `${usd(s.pool.mintAvailable)} / ${usd(s.pool.mintLimit)}`, gauge(ratio(s.pool.mintAvailable, s.pool.mintLimit / 2n), '剩余铸造额度')),
          h('dt', {}, '现在还能赎回'), h('dd', {}, `${usd(s.pool.redeemAvailable)} / ${usd(s.pool.redeemLimit)}`, gauge(ratio(s.pool.redeemAvailable, s.pool.redeemLimit / 2n), '剩余赎回额度')))),
        section('国库', null, h('dl', { class: 'readings' }, h('dt', {}, '费用收入'), h('dd', {}, `${usd(s.treasuryBalance)} pbUSD`))))),
  ];
}
/** Always six decimals, so the three numbers line up and can be compared by eye. */
const formatFixed = (v) => { const [i, f = ''] = formatDecimal(v, 6).split('.'); return `${i}.${f.padEnd(6, '0')}`; };

// ---- queue ----
function callLines(app, e) {
  const c = describeCall(app.state.addresses, e.target, e.data);
  return h('div', { class: 'call' }, h('strong', {}, c.title), h('span', { class: 'call-on' }, c.contract ?? '未知合约', ' ', h('span', { class: 'hex' }, c.signature)),
    h('dl', {}, c.rows.flatMap((r) => [h('dt', {}, r.label), h('dd', { class: r.isAddress ? 'hex' : null }, r.text)])), !c.known && h('p', { class: 'msg bad' }, '面板不认识这个调用。查清来历之前请先取消。'),
    c.fn === 'updateAuthority' && h('p', { class: 'msg bad' }, c.action.danger.text));
}
function queue(app) {
  const d = app.derived;
  if (!d) return waiting(app, '队列');
  const open = d.queue.filter(isOpen);
  const past = d.queue.filter((e) => !isOpen(e)).slice(0, 30);
  const { account, roles } = app.session;
  const active = new Map([...roles].filter(([, r]) => r.active));
  const blocked = Boolean(app.writesBlocked());
  return [
    section('排队中的操作', '敏感操作先排队、等延时、再由发起人执行。守护者和总管理员可以随时取消。', open.length ? h('ul', { class: 'queue' }, open.map((e) => h('li', { class: e.status },
      callLines(app, e),
      h('div', { class: 'queue-when' }, lamp(e.status === 'ready' ? 'good' : 'later', STATUS_TEXT[e.status]),
        h('dl', {}, h('dt', {}, '发起人'), h('dd', {}, addr(e.caller, app.state.addresses)),
          h('dt', {}, '可执行'), h('dd', {}, formatTime(e.when), e.status === 'waiting' && h('span', { class: 'sub' }, '还有 ', until(e.when, '马上'))),
          h('dt', {}, '作废'), h('dd', {}, formatTime(e.expires)))),
      h('div', { class: 'queue-act' },
        button('执行', () => app.dialog.start({ call: { to: e.target, data: e.data, value: 0n } }), { class: 'primary', disabled: blocked || !canExecute(e, account), title: e.status !== 'ready' ? '还没到时间' : canExecute(e, account) ? undefined : '只有发起人能执行' }),
        button('取消', () => app.dialog.start({ call: { cancel: e } }), { class: 'danger', disabled: blocked || !canCancel(e, account, active), title: canCancel(e, account, active) ? undefined : '只有发起人、总管理员或守护者能取消' }),
        account && e.status === 'ready' && !canExecute(e, account) && h('p', { class: 'note' }, '只有发起人能执行。')))))
      : h('p', { class: 'empty' }, '现在没有排队的操作。')),
    section('已结束', null, table([['操作'], ['状态'], ['发起人'], ['原定时间']], past.map((e) => {
      const c = describeCall(app.state.addresses, e.target, e.data);
      return [h('span', {}, h('b', {}, c.title), h('span', { class: 'sub' }, c.rows.map((r) => `${r.label} ${r.isAddress && String(r.value).length === 42 ? `${r.value.slice(0, 6)}…${r.value.slice(-4)}` : r.text}`).join('，'))), STATUS_TEXT[e.status], addr(e.caller, app.state.addresses), formatTime(e.when)];
    }), { empty: '还没有结束的操作。' })),
  ];
}

// ---- roles ----
function roles(app) {
  const d = app.derived;
  const own = app.session.account;
  const byRole = (id) => d.holders.filter((x) => x.role === id);
  const now = app.state.head.timestamp;
  return [
    section('角色和持有人', `一个地址可以有多个角色。授予和撤销都由总管理员发起，要先排队。最短延时 ${formatDuration(app.state.consts.minDelay)}。`,
      h('div', { class: 'bar' }, act(app, 'PetAccessManager.grantRole', { label: '授予角色', kind: 'primary' })),
      !d ? waiting(app, '角色') : table([['角色'], ['能做什么'], ['持有人'], ['执行延时', { num: true }], ['操作', { act: true }]], Object.entries(ROLE).flatMap(([key, id]) => {
        const holders = byRole(id);
        const name = h('span', {}, h('b', {}, ROLE_INFO[key]?.[0] ?? key), h('span', { class: 'sub' }, key));
        const duty = ROLE_INFO[key]?.[1] ?? '';
        if (!holders.length) return [[name, duty, h('span', { class: 'bad' }, '没有人持有'), DELAYED_ROLES.has(id) ? '必须有延时' : '', act(app, 'PetAccessManager.grantRole', { values: { roleId: id }, label: '授予' })]];
        return holders.map((x, i) => [i ? h('span', { class: 'sub' }, key) : name, i ? '' : duty,
          h('span', {}, addr(x.account, app.state.addresses), x.account === own && h('span', { class: 'tag' }, '你'), x.since > now && h('span', { class: 'sub' }, `${formatTime(x.since)} 起生效`)),
          h('span', {}, x.delay === 0n ? '立即' : formatDuration(x.delay), x.effect !== 0n && h('span', { class: 'sub' }, `${formatTime(x.effect)} 改为 ${formatDuration(x.pendingDelay)}`)),
          x.account === own && id !== ROLE.ADMIN ? act(app, 'PetAccessManager.renounceRole', { values: { roleId: id, account: x.account }, locked: ['roleId', 'account'], label: '放弃' })
            : act(app, 'PetAccessManager.revokeRole', { values: { roleId: id, account: x.account }, locked: ['roleId', 'account'], label: '撤销' })]);
      }))),
    section('移交总管理员', null, h('ol', { class: 'howto' }, h('li', {}, '现任总管理员给新地址授予“总管理员”，排队后执行。'), h('li', {}, '用新地址登录本面板，确认能看到总管理员角色。'), h('li', {}, '由新地址撤销旧地址。合约不允许最后一位总管理员消失。'))),
  ];
}

// ---- parameters ----
const ROW = {
  'FeeOracle.setPrice': (s) => OPS.map((label, op) => [label, `${usd(s.oracle.prices[op].price)} pbUSD${s.oracle.prices[op].free ? '，可免费' : ''}`, { op }]),
  'AccountPolicy.setTier': (s) => TIERS.map((label, tier) => { const t = s.policy.tiers[tier]; return [label, `免费 ${t.freePerDay}，上限 ${t.actionsPerDay}，折扣 ${TYPES.percent.format(t.discountBps)}`, { tier }]; }),
};
function paramRows(app, action) {
  const s = app.state;
  const role = requiredRole(action, app.integrity.fnRoles);
  const held = app.session.roles.get(role);
  const who = () => h('span', { class: `need ${held?.active ? 'held' : ''}` }, role === null ? '任何账户' : roleLabel(role));
  const make = (title, now, values) => {
    const b = action.bounds?.(s, { ...(action.initial?.(s, values) ?? {}), ...values }) ?? {};
    const range = action.args.filter(([k]) => b[k]).map(([k, l, t]) => h('span', { class: 'line' }, action.args.filter(([x]) => b[x]).length > 1 && h('i', {}, `${l} `), boundsText(t, b[k])));
    return [h('b', {}, title), now, range, who(), act(app, action.id, { values, locked: Object.keys(values ?? {}), label: '修改' })];
  };
  if (ROW[action.id]) return ROW[action.id](s).map(([label, now, values]) => make(action.id === 'FeeOracle.setPrice' ? `${label}价格` : `${label} 权益`, now, values));
  const init = action.initial?.(s, {}) ?? {};
  const now = action.args.filter(([k]) => init[k] !== undefined).map(([k, l, t]) => h('span', { class: 'line' }, action.args.length > 1 && h('i', {}, `${l} `), t === 'addresses' ? `${init[k].length} 个` : TYPES[t].format(init[k])));
  return [make(action.title, now.length ? now : '填写时读取', undefined)];
}
const PARAM_ORDER = ['FeeOracle', 'ReservePool', 'GasTank', 'AccountPolicy', 'PetGateway', 'ResultOracle'];
const PARAM_SKIP = new Set(['pause', 'unpause', 'blacklist', 'unblacklist', 'setVip', 'veto', 'withdraw', null, 'protect']);
function params(app) {
  const cols = [['参数'], ['现在'], ['合约允许的范围'], ['需要角色'], ['操作', { act: true }]];
  return [
    h('p', { class: 'page-lead' }, '范围写死在合约里，任何角色都不能越过。带延时的角色提交后先进队列。'),
    ...PARAM_ORDER.map((c) => section(c, DUTY[c], table(cols, offeredActions(c).filter((a) => !PARAM_SKIP.has(a.fn)).flatMap((a) => paramRows(app, a))))),
    section('没有可调参数的合约', null, h('p', { class: 'note' }, `${MANAGED.filter((c) => !PARAM_ORDER.includes(c)).join('、')}、PbUSD。它们的受限功能只有网关能调用，或在别的页面里：国库提款在“资金”，奖池在“赛果和奖金”，暂停在“紧急”。`)),
    h('details', { class: 'advanced' }, h('summary', {}, '高级：直接修改权限表'), h('p', { class: 'note' }, '这些功能改变谁能做什么。部署脚本已按设计配好，平时用不到。全部要总管理员角色并排队。'),
      table([['功能'], ['说明'], ['操作', { act: true }]], [...offeredActions('PetAccessManager').filter((a) => a.advanced), ACTIONS.get('AccountPolicy.protect')].map((a) => [h('span', {}, h('b', {}, a.title), h('span', { class: 'sub hex' }, `${a.contract}.${a.fn}`)), a.intro, act(app, a.id, { label: '打开' })]))),
  ];
}

// ---- blacklist and VIP ----
function lookup(app, key, render) {
  const ui = app.ui[key] ??= { text: '', result: null, error: null };
  const go = async (e) => {
    e.preventDefault();
    ui.result = null;
    try {
      const account = parseAddress(ui.text);
      ui.error = null;
      const epoch = app.epoch();
      const at = app.chain.read;
      const [blocked, guarded, vip, tier, left, balance, admin] = await Promise.all([at('AccountPolicy', 'isBlacklisted', [account]), at('AccountPolicy', 'isProtected', [account]), at('AccountPolicy', 'vipOf', [account]),
        at('AccountPolicy', 'tierOf', [account]), at('AccountPolicy', 'remainingToday', [account]), at('PbUSD', 'balanceOf', [account]), at('PetAccessManager', 'hasRole', [BigInt(ROLE.ADMIN), account])]);
      if (epoch !== app.epoch()) return;
      ui.result = { account, blocked, guarded: guarded || admin[0], vip: { tier: vip[0], expiry: BigInt(vip[1]) }, tier, left, balance };
    } catch (err) { ui.error = err instanceof InputError ? err.message : '没有查到，请稍后再试。'; }
    app.render();
  };
  const r = ui.result;
  return [
    h('form', { class: 'lookup', onsubmit: go }, h('label', { for: `q-${key}` }, '查询地址'), h('span', { class: 'pair' }, h('input', { id: `q-${key}`, type: 'text', class: 'wide-hex', placeholder: '0x…', autocomplete: 'off', spellcheck: 'false', value: ui.text, oninput: (e) => { ui.text = e.target.value; } }), h('button', { type: 'submit' }, '查询')), ui.error && h('p', { class: 'field-error', role: 'alert' }, ui.error)),
    r && h('div', { class: 'result', role: 'status' }, addr(r.account, app.state.addresses, { full: true }), h('dl', { class: 'readings' },
      h('dt', {}, '黑名单'), h('dd', { class: r.blocked ? 'bad' : '' }, r.blocked ? '已拉黑，操作全部冻结' : '不在名单'),
      h('dt', {}, '等级'), h('dd', {}, TIERS[r.tier], r.vip.tier !== r.tier && h('span', { class: 'sub' }, 'VIP 已到期')),
      h('dt', {}, '今天还能做'), h('dd', {}, `${r.left[0]} 次，其中免费 ${r.left[1]} 次`), h('dt', {}, 'pbUSD 余额'), h('dd', {}, usd(r.balance)),
      r.guarded && h('dt', {}, '保护'), r.guarded && h('dd', {}, '系统合约或总管理员，不能拉黑')), h('div', { class: 'bar' }, render(r))),
  ];
}
function blacklist(app) {
  const d = app.derived;
  return [
    section('查询和处理', ['需要角色 ', roleNote(app, 'COMPLIANCE'), '。立即生效。'], lookup(app, 'blacklist', (r) => (r.blocked
      ? act(app, 'AccountPolicy.unblacklist', { values: { account: r.account }, locked: ['account'], kind: 'primary' })
      : act(app, 'AccountPolicy.blacklist', { values: { account: r.account }, locked: ['account'], kind: 'danger' }))), h('div', { class: 'bar' }, act(app, 'AccountPolicy.blacklist', { label: '直接填写地址拉黑' }))),
    section('现在的黑名单', '被拉黑的地址不能做动作、铸造、赎回、领奖，也不能转出或收到 pbUSD。余额只是冻结，没有人能没收。', !d ? waiting(app, '黑名单') : table([['地址'], ['原因'], ['操作人'], ['区块', { num: true }], ['操作', { act: true }]],
      d.blacklist.map(({ account, log }) => [addr(account, app.state.addresses), formatReason(log.args.reason), addr(log.args.by, app.state.addresses), formatDecimal(log.block, 0), act(app, 'AccountPolicy.unblacklist', { values: { account }, locked: ['account'], label: '移出' })]), { empty: '黑名单是空的。' })),
  ];
}
function vip(app) {
  const d = app.derived;
  const now = app.state.head.timestamp;
  return [
    h('p', { class: 'msg info' }, 'VIP 不能绕过安全检查：签名、储备、gas tank 预算、铸造限额、黑名单和赛果校验对 VIP 一样有效。同时在两个名单里时，以黑名单为准。VIP 也不是管理员，要改参数得另外授予角色。'),
    section('VIP 名单', ['需要角色 ', roleNote(app, 'VIP_MANAGER'), '。立即生效。'], h('div', { class: 'bar' }, act(app, 'AccountPolicy.setVip', { label: '添加 VIP', kind: 'primary', values: { expiry: MAX_U64 } })),
      !d ? waiting(app, '名单') : table([['地址'], ['等级'], ['到期'], ['操作', { act: true }]], d.vips.map((v) => [addr(v.account, app.state.addresses), TIERS[v.tier], h('span', { class: v.expiry < now ? 'bad' : '' }, v.expiry === MAX_U64 ? '长期有效' : formatTime(v.expiry), v.expiry < now && '，已到期'),
        h('span', { class: 'bar tight' }, act(app, 'AccountPolicy.setVip', { values: v, locked: ['account'], label: '修改' }), act(app, 'AccountPolicy.setVip', { values: { account: v.account, tier: 0, expiry: 0n }, locked: ['account', 'tier'], label: '移出' }))]), { empty: '还没有 VIP。' })),
    section('各等级权益', ['需要角色 ', roleNote(app, 'PRICING'), '，要排队。'], table([['等级'], ['每日免费', { num: true }], ['每日上限', { num: true }], ['费用折扣', { num: true }], ['操作', { act: true }]],
      TIERS.map((label, tier) => { const t = app.state.policy.tiers[tier]; return [label, `${t.freePerDay} 次`, `${formatDecimal(t.actionsPerDay, 0)} 次`, TYPES.percent.format(t.discountBps), act(app, 'AccountPolicy.setTier', { values: { tier }, locked: ['tier'], label: '修改' })]; }))),
    section('查询地址', null, lookup(app, 'vip', (r) => act(app, 'AccountPolicy.setVip', { values: r.vip.tier ? { account: r.account, ...r.vip } : { account: r.account, expiry: MAX_U64 }, locked: ['account'], label: r.vip.tier ? '修改 VIP' : '设为 VIP', kind: 'primary' }))),
  ];
}

// ---- funds ----
function funds(app) {
  const { state: s, derived: d } = app;
  const { balance, limits, left } = s.tank;
  return [
    h('div', { class: 'split even' },
      section('Gas tank', '只给登记的中继报销 gas。', h('p', { class: 'figure' }, tao(balance, 6), h('span', {}, ' TAO')),
        h('div', { class: 'bar' }, act(app, 'GasTank.fund', { kind: 'primary' }), act(app, 'GasTank.withdraw'), act(app, 'GasTank.setLimits', { label: '改上限' })),
        h('dl', { class: 'readings' }, h('dt', {}, 'gas 单价上限'), h('dd', {}, TYPES.gwei.format(limits.maxGasPrice)), h('dt', {}, '单笔报销上限'), h('dd', {}, `${tao(limits.maxPerTx)} TAO`),
          h('dt', {}, '今日剩余预算'), h('dd', {}, `${tao(left.total, 6)} / ${tao(limits.dailyBudget)} TAO`), h('dt', {}, '今日剩余免费预算'), h('dd', {}, `${tao(left.free, 6)} / ${tao(limits.dailyFreeBudget)} TAO`)),
        h('p', { class: 'note' }, '提取和改上限需要角色 ', roleNote(app, 'TANK'), '，要排队；提取只能打到执行人自己的账户。')),
      section('国库', '用户付的 pbUSD 费用。', h('p', { class: 'figure' }, usd(s.treasuryBalance), h('span', {}, ' pbUSD')), h('div', { class: 'bar' }, act(app, 'Treasury.withdraw', { kind: 'primary' })),
        h('p', { class: 'note' }, '需要角色 ', roleNote(app, 'TREASURY'), '，要排队。'))),
    section('中继', '中继先垫付网络费，再由 gas tank 报销。中继自己的余额用完就无法提交。', h('div', { class: 'bar' }, act(app, 'PetAccessManager.grantRole', { values: { roleId: ROLE.RELAYER, executionDelay: 0n }, locked: ['roleId'], label: '添加中继' })),
      !d ? waiting(app, '中继') : table([['地址'], ['自有余额', { num: true }], ['操作', { act: true }]], d.relayers.map((r) => [addr(r.account, s.addresses), `${tao(r.balance, 6)} TAO`, act(app, 'PetAccessManager.revokeRole', { values: { roleId: ROLE.RELAYER, account: r.account }, locked: ['roleId', 'account'], label: '撤销' })]), { empty: '没有登记的中继，代付操作无人提交。' })),
  ];
}

// ---- results ----
const ROUND = { challenge: ['later', '挑战期'], final: ['good', '已最终确定'], vetoed: ['bad', '已否决'], none: ['', '还没有结果'] };
function results(app) {
  const { state: s, derived: d } = app;
  return [
    section('各轮结果和奖金', '结果要先过挑战期才算数。奖金没有注足时，谁都领不了。', h('div', { class: 'bar' }, act(app, 'PrizePool.fund', { kind: 'primary' })),
      !d ? waiting(app, '赛果') : table([['轮次', { num: true }], ['状态'], ['奖金总额', { num: true }], ['已注资', { num: true }], ['已领取', { num: true }], ['结果指纹'], ['操作', { act: true }]], d.rounds.map((r) => {
        const has = r.finalAt !== 0n;
        return [String(r.round), h('span', {}, lamp(...ROUND[r.status]), r.status === 'challenge' && h('span', { class: 'sub' }, '还有 ', until(r.finalAt, '即将确定')), r.vetoes.length > 0 && r.status !== 'vetoed' && h('span', { class: 'sub' }, `否决过 ${r.vetoes.length} 次`)),
          has ? usd(r.total) : '无', h('span', { class: has && r.funded < r.total ? 'bad' : '' }, usd(r.funded)), usd(r.claimed), has ? hash(r.root, '结果指纹') : '无',
          h('span', { class: 'bar tight' }, r.status === 'challenge' && act(app, 'ResultOracle.veto', { values: { round: r.round }, locked: ['round'], kind: 'danger' }), act(app, 'PrizePool.fund', { values: { round: r.round, ...(has && r.funded < r.total ? { amount: r.total - r.funded } : {}) }, locked: ['round'] }))];
      }), { empty: '还没有比赛结果或注资。' })),
    section('验证者', ['更换需要角色 ', roleNote(app, 'RESULT_ADMIN'), '，要排队；否决需要角色 ', roleNote(app, 'RESULT_VETO'), '，立即生效。'],
      h('div', { class: 'bar' }, act(app, 'ResultOracle.setValidators', { label: '更换验证者或门槛' }), act(app, 'ResultOracle.setChallengePeriod')),
      h('dl', { class: 'readings' }, h('dt', {}, '签名门槛'), h('dd', {}, `${s.results.threshold}${d?.validators ? ` / ${d.validators.length}` : ''} 个`), h('dt', {}, '挑战期'), h('dd', {}, formatDuration(s.results.challengePeriod)), h('dt', {}, '验证者集合版本'), h('dd', {}, String(s.results.epoch))), h('p', { class: 'note' }, '现在的验证者：'),
      !d ? waiting(app, '验证者') : d.validators ? h('ol', { class: 'people' }, d.validators.map((v) => h('li', {}, addr(v, s.addresses)))) : h('p', { class: 'msg warn' }, '事件里的验证者名单和链上版本对不上，请稍后刷新。')),
  ];
}

// ---- emergency ----
function emergency(app) {
  const s = app.state;
  return [
    h('p', { class: 'page-lead' }, '暂停需要 ', roleNote(app, 'GUARDIAN'), '，立即生效。解除暂停需要 ', roleNote(app, 'ADMIN'), '，要排队。两者都要输入合约名确认。'),
    h('ul', { class: 'breakers' }, ['PetGateway', ...PAUSABLE.filter((n) => n !== 'PetGateway')].map((n) => h('li', { class: s.paused[n] ? 'off' : 'on' },
      h('div', {}, h('h2', {}, n), s.paused[n] ? lamp('warn', '已暂停') : lamp('good', '运行中')),
      h('p', {}, PAUSE_EFFECT[n]?.join('')),
      h('div', { class: 'bar' }, s.paused[n] ? act(app, `${n}.unpause`, { kind: 'primary' }) : act(app, `${n}.pause`, { kind: 'danger' }))))),
    section('其他紧急手段', null, h('ul', { class: 'howto' }, h('li', {}, '发现可疑的排队操作：去', h('a', { href: '#queue' }, '队列'), '取消，守护者随时可以做。'), h('li', {}, '中继私钥泄露：去', h('a', { href: '#funds' }, '资金'), '撤销它；撤销要排队，期间先暂停 GasTank。'),
      h('li', {}, '比赛结果有假：去', h('a', { href: '#results' }, '赛果和奖金'), '在挑战期内否决。'))),
  ];
}

// ---- activity ----
function activity(app) {
  if (!app.logs) return waiting(app, '操作记录');
  const ui = app.ui.activity ??= { contract: '', limit: 40 };
  const all = describeEvents(app.logs, app.state.addresses).filter((e) => !ui.contract || e.contract === ui.contract);
  const shown = all.slice(0, ui.limit);
  app.wantTimes(shown.map((e) => e.block));
  const sel = h('select', { id: 'log-contract', onchange: (e) => { ui.contract = e.target.value; ui.limit = 40; app.render(); } }, h('option', { value: '' }, '全部合约'), Object.keys(ABI).filter((n) => RESTRICTED[n] || n === 'PrizePool').map((n) => h('option', { value: n }, n)));
  sel.value = ui.contract;
  return section('管理操作记录', '来自链上事件，最新的在前。用户的普通动作、转账和报销不在这里。', h('div', { class: 'bar' }, h('label', { for: 'log-contract' }, '合约'), sel),
    table([['时间'], ['合约'], ['事件'], ['对象'], ['操作人'], ['交易']], shown.map((e) => [h('span', { class: 'num' }, app.times.has(e.block) ? formatTime(app.times.get(e.block)) : '…', h('span', { class: 'sub' }, `区块 ${formatDecimal(e.block, 0)}`)),
      e.contract, h('span', {}, h('b', {}, e.title), e.detail && h('span', { class: 'sub' }, e.detail)), e.account ? addr(e.account, app.state.addresses) : '', e.who ? addr(e.who, app.state.addresses) : '', hash(e.tx)])),
    all.length > shown.length && button(`再显示 40 条（共 ${all.length} 条）`, () => { ui.limit += 40; app.render(); }));
}

// ---- help ----
function help(app) {
  return [
    section('这个面板怎么保护系统', null, h('ul', { class: 'howto' },
      h('li', {}, '权限只由链上的 PetAccessManager 决定。页面把按钮变灰只是方便，不是保护；绕过页面直接发交易，没有角色一样会被合约拒绝。'),
      h('li', {}, '页面没有服务器，也不保存任何密钥。它永远不会要你的私钥或助记词，要的一定是假的。'),
      h('li', {}, '每次写操作都先模拟，再把合约地址、函数、参数、现值和新值列出来。请和钱包里显示的内容对照后再签。'),
      h('li', {}, '带延时的操作分三步：排队、等待、由同一个账户回来执行。7 天内不执行就作废。'),
      h('li', {}, '合约地址随页面发布，不能用网址参数改。请只用你自己部署的网址打开，并核对下面的地址。'))),
    section('合约地址', `链 ${app.deployment.chainId}，部署于区块 ${app.deployment.deployBlock}，RPC ${app.deployment.rpcUrl}`, table([['合约'], ['地址']], Object.entries(app.deployment.contracts).map(([n, a]) => [n, addr(a, null, { full: true })]))),
  ];
}

export const PAGES = {
  overview: ['总览', overview], queue: ['队列', queue], activity: ['操作记录', activity],
  roles: ['角色', roles], params: ['参数', params], blacklist: ['黑名单', blacklist], vip: ['VIP 白名单', vip],
  funds: ['资金', funds], results: ['赛果和奖金', results], emergency: ['紧急', emergency], help: ['使用说明', help],
};
export const NAV = [['查看', ['overview', 'queue', 'activity']], ['管理', ['roles', 'params', 'blacklist', 'vip']], ['资金和比赛', ['funds', 'results']], ['处置', ['emergency', 'help']]];
export { rateBounds };
