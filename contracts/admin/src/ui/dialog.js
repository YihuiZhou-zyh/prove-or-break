// The write dialog: fill in -> check -> sign -> outcome. Every write of the panel goes through here.
import { ACTIONS, boundsText, buildCall, readForm } from '../lib/actions.js';
import { explain } from '../lib/errors.js';
import { Blocked, prepare, send } from '../lib/tx.js';
import { TYPES, roleLabel } from '../lib/types.js';
import { InputError, REASONS, formatDuration, formatTime } from '../lib/units.js';
import { addr, button, h, hash } from './dom.js';

const STEPS = ['填写', '核对', '签名', '结果'];

/**
 * app: { chain, state, session, now(), writesBlocked(), refresh(), setTx(), epoch }
 * request: { id, values, locked } opens a form; { call: { to, data, value } | { cancel } } goes straight to the check.
 */
export function createDialog(app) {
  const el = h('dialog', { class: 'sheet', 'aria-labelledby': 'sheet-title' });
  document.body.append(el);
  let run = 0;
  let returnFocus = null;
  let onClosed = null;
  // The event arrives after close() returns; by then the dialog may already be open again for something else.
  el.addEventListener('close', () => { if (el.open) return; run++; el.replaceChildren(); returnFocus?.isConnected && returnFocus.focus(); onClosed?.(); });

  const frame = (step, title, ...body) => {
    el.replaceChildren(
      h('header', { class: 'sheet-head' }, h('h2', { id: 'sheet-title', tabindex: '-1' }, title), button('关闭', () => el.close(), { class: 'quiet', 'aria-label': '关闭窗口' })),
      h('ol', { class: 'steps', 'aria-label': '进度' }, STEPS.map((s, i) => h('li', { class: i < step ? 'done' : i === step ? 'now' : '', 'aria-current': i === step ? 'step' : null }, s))),
      ...body);
    el.scrollTop = 0;
  };
  const note = (kind, ...text) => h('p', { class: `msg ${kind}`, role: kind === 'bad' ? 'alert' : 'status' }, ...text);
  const open = (finished) => { onClosed = finished ?? null; if (!el.open) { returnFocus = document.activeElement; el.showModal(); } };

  // ---- step 1: form ----
  function form(action, text, { locked = [], after = null, failure = null } = {}) {
    const refs = {};
    const paint = (touched) => {
      const r = readForm(action, text, app.state, app.now());
      for (const [key, , type] of action.args) {
        const ref = refs[key];
        if (!ref) continue;
        const show = r.errors[key] && (touched === 'all' || ref.touched);
        ref.error.textContent = show ? r.errors[key] : '';
        ref.control.setAttribute('aria-invalid', show ? 'true' : 'false');
        const b = r.bounds[key] && boundsText(type, r.bounds[key]);
        ref.bounds.textContent = b ? `允许 ${b}` : '';
        const v = r.values[key];
        ref.preview.textContent = v !== undefined && !r.errors[key] && ['number', 'text', 'area'].includes(TYPES[type].input) && type !== 'address' && type !== 'label'
          ? (type === 'addresses' ? `${v.length} 个地址` : `= ${TYPES[type].format(v)}`) : '';
      }
      formError.textContent = touched === 'all' || Object.values(refs).some((x) => x.touched) ? r.errors._form ?? '' : '';
      notes.replaceChildren(...r.notes.map((n) => note('warn', n)));
      return r;
    };
    const change = (key, value) => {
      text[key] = value;
      refs[key].touched = true;
      if (action.reinit === key) { // another tier or operation: start again from its own current values
        const fresh = initialText(action, { [key]: Number(value) });
        for (const k of Object.keys(fresh)) if (k !== key) text[k] = fresh[k];
        return form(action, text, { locked, after });
      }
      if (action.id === 'AccountPolicy.setVip' && key === 'tier') refs.expiry.row.hidden = Number(value) === 0;
      paint();
    };
    const control = (key, type, id) => {
      const t = TYPES[type];
      const common = { id, 'aria-describedby': `${id}-help`, disabled: locked.includes(key) };
      const options = (list) => [h('option', { value: '' }, '请选择'), ...list.map(([v, l]) => h('option', { value: v }, l))];
      const pick = (list) => { const s = h('select', { ...common, onchange: (e) => change(key, e.target.value) }, options(list)); s.value = text[key] ?? ''; return s; };
      if (t.input === 'select') return pick(t.options);
      if (t.input === 'target') return pick(t.options);
      if (t.input === 'fnlist') return pick(t.options);
      if (t.input === 'check') return h('input', { ...common, type: 'checkbox', checked: text[key] === true, onchange: (e) => change(key, e.target.checked) });
      if (t.input === 'area') return h('textarea', { ...common, rows: '5', placeholder: t.placeholder, spellcheck: 'false', value: text[key] ?? '', oninput: (e) => change(key, e.target.value) });
      if (t.input === 'time') {
        const forever = text[key] === 'forever';
        const date = h('input', { ...common, type: 'datetime-local', disabled: forever, value: forever ? '' : text[key] ?? '', oninput: (e) => change(key, e.target.value) });
        const box = h('input', { type: 'checkbox', checked: forever, onchange: (e) => { date.disabled = e.target.checked; change(key, e.target.checked ? 'forever' : date.value); } });
        return h('span', { class: 'pair' }, date, h('label', { class: 'check' }, box, '长期有效'));
      }
      if (t.input === 'reason') {
        const custom = h('input', { type: 'text', placeholder: '简短代码，例如 case-2041', maxlength: '64', hidden: true, 'aria-label': '自定义原因代码', oninput: (e) => change(key, e.target.value) });
        const s = h('select', { ...common, onchange: (e) => { custom.hidden = e.target.value !== '*'; change(key, e.target.value === '*' ? custom.value : e.target.value); if (!custom.hidden) custom.focus(); } },
          options([...Object.entries(REASONS), ['*', '自己写']]));
        return h('span', { class: 'pair stack' }, s, custom);
      }
      const input = h('input', { ...common, type: 'text', inputmode: t.input === 'number' ? 'decimal' : null, autocomplete: 'off', spellcheck: 'false', placeholder: t.placeholder, value: text[key] ?? '', class: type === 'address' ? 'wide-hex' : t.input === 'number' ? 'num' : null, oninput: (e) => change(key, e.target.value) });
      return t.unit ? h('span', { class: 'with-unit' }, input, h('span', { class: 'unit' }, t.unit)) : input;
    };
    const fields = action.args.map(([key, label, type, o]) => {
      const id = `f-${key}`;
      const c = control(key, type, id);
      const error = h('span', { class: 'field-error', role: 'alert' });
      const bounds = h('span', { class: 'field-bounds' });
      const preview = h('output', { class: 'field-preview', for: id });
      const row = h('div', { class: `field ${TYPES[type].input}` }, h('label', { for: id }, label), c,
        h('span', { class: 'field-help', id: `${id}-help` }, o?.help && h('span', {}, o.help), bounds, preview, type === 'reason' && h('span', {}, '链上只存代码的哈希。自己写的代码请另外留底，不要写个人信息。')), error);
      refs[key] = { control: c.matches('input,select,textarea') ? c : c.querySelector('input,select'), error, bounds, preview, row, touched: false };
      if (action.id === 'AccountPolicy.setVip' && key === 'expiry') row.hidden = Number(text.tier) === 0 && text.tier !== undefined && text.tier !== '';
      return row;
    });
    const formError = h('p', { class: 'field-error', role: 'alert' });
    const notes = h('div');
    const f = h('form', { class: 'sheet-body', novalidate: true, onsubmit: (e) => {
      e.preventDefault();
      const r = paint('all');
      if (!r.ok) { const bad = Object.values(refs).find((x) => x.control.getAttribute('aria-invalid') === 'true'); bad?.control.focus(); return; }
      check({ to: app.chain.contracts[action.contract], data: buildCall(action, r.values), value: action.value?.(r.values) ?? 0n }, { back: () => form(action, text, { locked, after }), after });
    } }, action.intro && h('p', { class: 'lead' }, action.intro), failure && note('bad', failure), fields, formError, notes,
    h('div', { class: 'sheet-actions' }, h('button', { type: 'submit', class: 'primary' }, '下一步：核对')));
    frame(0, action.title, f);
    paint();
    (Object.values(refs).find((x) => !x.control.disabled)?.control ?? el.querySelector('h2')).focus();
  }

  function initialText(action, given) {
    const start = { ...(action.initial?.(app.state, given) ?? {}), ...given };
    const text = {};
    for (const [key, , type] of action.args) {
      const v = start[key];
      if (v === undefined) { if (TYPES[type].input === 'check') text[key] = false; continue; }
      text[key] = type === 'target' ? Object.entries(app.state.addresses).find(([, a]) => a === v)?.[0] : TYPES[type].text(v);
    }
    return text;
  }

  // ---- step 2: check ----
  async function check(request, { back = null, after = null, notice = null } = {}) {
    const mine = ++run;
    frame(1, '正在核对', h('div', { class: 'sheet-body' }, note('busy', '正在读取链上现值，并模拟这笔交易。')));
    let review;
    try { review = await prepare(app.chain, app.session.account, request, app.state); } catch (e) {
      if (mine !== run) return;
      frame(1, '不能继续', h('div', { class: 'sheet-body' }, note('bad', e instanceof Blocked || e instanceof InputError ? e.message : explain(e).text), h('div', { class: 'sheet-actions' }, back && button('返回修改', back))));
      return;
    }
    if (mine === run) show(review, { back, after, notice, request });
  }

  function timing(r) {
    if (r.mode === 'schedule') return ['later', '进入队列，不会马上执行', `要等 ${formatDuration(r.access.delay)}，最早 ${formatTime(r.when)} 由你本人回来执行。排队期间守护者可以取消，7 天内不执行就作废。`];
    if (r.mode === 'execute') return ['soon', '等待时间已过，立即执行', '签名后马上改变链上状态。'];
    if (r.mode === 'cancel') return ['soon', '立即取消', '这条排队操作会作废，要做的话得重新排队。'];
    if (r.mode === 'waiting') return ['later', '已在队列里', `最早 ${formatTime(r.when)} 可以执行。`];
    if (r.mode === 'denied') return ['never', '你没有权限', '页面不会发送这笔交易；就算绕过页面，合约也会拒绝。'];
    return ['soon', '立即执行', '签名后马上改变链上状态。'];
  }

  function show(r, { back, after, notice, request }) {
    const { call } = r;
    const [cls, head, sub] = timing(r);
    const hasOld = r.rows.some((x) => x.before !== null);
    const outer = r.mode === 'schedule' ? 'PetAccessManager.schedule' : r.mode === 'cancel' ? 'PetAccessManager.cancel' : null;
    const phrase = r.tx && r.mode !== 'cancel' ? r.danger?.phrase : null;
    const sign = button({ schedule: '用钱包签名，加入队列', cancel: '用钱包签名，取消排队' }[r.mode] ?? `用钱包签名，${call.action?.verb ?? '执行'}`, () => go(r, { back, after, request }), { class: `primary ${r.mode === 'schedule' ? 'later' : ''}` });
    const accept = h('input', { type: 'checkbox', onchange: () => gate() });
    const typed = h('input', { type: 'text', id: 'confirm', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', oninput: () => gate() });
    const risky = r.mode === 'schedule' && (r.rehearsal?.error || r.rehearsal?.unavailable);
    const blocked = app.writesBlocked();
    const gate = () => { sign.disabled = Boolean(blocked || !r.tx || r.problems.length || r.prerequisite || (risky && !accept.checked) || (phrase && typed.value.trim() !== phrase)); };
    const role = r.mode === 'cancel' ? '发起人、总管理员或守护者' : r.access.open ? '不需要角色，任何账户都可以' : `${roleLabel(r.access.roleId)}（${r.access.member ? '你有' : '你没有'}）`;
    frame(1, call.title, h('div', { class: 'sheet-body' },
      notice && note('warn', notice),
      h('div', { class: `timing ${cls}` }, h('strong', {}, head), h('span', {}, sub)),
      r.mode === 'cancel' && h('p', { class: 'lead' }, '要取消的操作：'),
      h('table', { class: 'diff' }, h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '内容'), hasOld && h('th', { scope: 'col' }, '现在'), h('th', { scope: 'col' }, hasOld ? '改为' : '值'))),
        h('tbody', {}, r.rows.map((x) => h('tr', { class: x.changed === false ? 'same' : x.changed ? 'changed' : '' }, h('th', { scope: 'row' }, x.label),
          hasOld && h('td', { 'data-label': '现在', class: x.isAddress ? 'hex' : null }, x.before ?? ''), h('td', { 'data-label': hasOld ? '改为' : '值', class: x.isAddress ? 'hex' : null }, x.after))))),
      r.noop && note('warn', '新值和现在一样，执行后不会有变化。'),
      h('dl', { class: 'facts' },
        h('dt', {}, '合约'), h('dd', {}, h('b', {}, call.contract ?? '未知合约'), addr(call.address, null, { full: true })),
        h('dt', {}, '函数'), h('dd', { class: 'hex' }, call.signature, outer && h('span', { class: 'sub' }, `通过 ${outer} 发送`)),
        h('dt', {}, '需要角色'), h('dd', {}, role),
        h('dt', {}, '签名账户'), h('dd', {}, addr(r.account, null, { full: true })),
        h('dt', {}, '模拟结果'), h('dd', {}, r.problems.length ? '会失败' : r.prerequisite ? '先要授权' : r.mode === 'schedule'
          ? (r.rehearsal?.error ? '排队会成功，但按现在的状态执行会失败' : r.rehearsal?.unavailable ? '排队会成功；没能预演执行' : '排队和到时执行都会成功') : '会成功')),
      r.problems.map((p) => note('bad', p)),
      blocked && note('bad', blocked),
      risky && h('div', {}, note('warn', r.rehearsal.error?.text ?? r.rehearsal.text), h('label', { class: 'check' }, accept, '我知道，仍然排队')),
      r.prerequisite && note('warn', r.prerequisite.text),
      r.danger?.text && r.mode !== 'cancel' && note('warn', r.danger.text),
      r.tx && h('details', {}, h('summary', {}, '原始交易数据'), h('p', { class: 'hex raw' }, `to ${r.tx.to}`), h('p', { class: 'hex raw' }, r.tx.data)),
      phrase && !r.problems.length && !r.prerequisite && h('div', { class: 'field' }, h('label', { for: 'confirm' }, '输入 ', h('b', { class: 'phrase' }, phrase), ' 以确认'), typed),
      h('div', { class: 'sheet-actions' }, back && button('返回修改', back),
        r.prerequisite ? button('先授权', () => start({ id: r.prerequisite.id, values: r.prerequisite.values, locked: ['spender'], after: { label: '继续注资', go: () => check(request, { back }) } }), { class: 'primary' }) : sign)));
    gate();
    el.querySelector('#sheet-title').focus();
  }

  // ---- steps 3 and 4: sign and outcome ----
  async function go(review, { back, after, request }) {
    const mine = ++run;
    const epoch = app.epoch();
    const title = review.mode === 'cancel' ? `取消：${review.call.title}` : review.call.title;
    const stage = (s, tx) => {
      if (epoch !== app.epoch()) return;
      const text = { checking: '发送前再核对一次账户、网络和链上状态。', wallet: '请在钱包里核对并确认。钱包显示的合约地址和数据应与上一步一致。', pending: '已发出，等待链上确认。可以关掉这个窗口，结果会显示在页面底部。' }[s];
      if (s === 'pending') app.setTx({ kind: 'busy', title, text: '等待链上确认', hash: tx });
      if (mine !== run) return;
      frame(2, title, h('div', { class: 'sheet-body' }, note('busy', text), tx && h('p', {}, '交易哈希 ', hash(tx))));
    };
    const out = await send(app.chain, app.session.provider, review, app.state, stage);
    if (epoch !== app.epoch()) return; // another account or chain: nothing of the old session may appear
    if (out.status === 'changed') { if (mine === run) show(out.review, { back, after, request, notice: out.text }); return; }
    const good = out.status === 'success';
    const text = !good ? out.text
      : review.mode === 'schedule' ? `已加入队列，最早 ${formatTime(review.when)} 可以执行。到时在“队列”里点“执行”。`
        : review.mode === 'cancel' ? '已取消，这条操作不会再执行。' : '已执行，链上状态已改变。';
    const heading = { success: review.mode === 'schedule' ? '已排队' : review.mode === 'cancel' ? '已取消' : '成功', rejected: '你拒绝了签名', reverted: '链上执行失败', replaced: '交易被替换', unknown: '还没有结果', failed: '没有发出' }[out.status];
    const kind = good ? 'good' : ['rejected', 'replaced', 'unknown'].includes(out.status) ? 'warn' : 'bad';
    if (out.hash) app.setTx({ kind, title: `${title}：${heading}`, text, hash: out.hash });
    if (out.hash) app.refresh();
    if (mine !== run) return;
    const retry = ['rejected', 'failed', 'reverted'].includes(out.status);
    frame(3, heading, h('div', { class: 'sheet-body' }, note(kind, text), h('p', { class: 'lead' }, title), out.hash && h('p', {}, '交易哈希 ', hash(out.hash)),
      h('div', { class: 'sheet-actions' }, retry && button('重新核对', () => check(request, { back, after })),
        good && after ? button(after.label, after.go, { class: 'primary' }) : button('完成', () => el.close(), { class: 'primary' }))));
    el.querySelector('#sheet-title').focus();
  }

  function start({ id, values = {}, locked = [], call = null, after = null }) {
    const action = id && ACTIONS.get(id);
    open();
    run++;
    if (call) return check(call);
    if (!action.args.length) return check({ to: app.chain.contracts[action.contract], data: buildCall(action, {}), value: 0n });
    return form(action, initialText(action, values), { locked, after });
  }

  return {
    start,
    close: () => { if (el.open) el.close(); },
    /** A plain window for wallet choice and the like. */
    plain(title, body, finished) {
      open(finished);
      el.replaceChildren(h('header', { class: 'sheet-head' }, h('h2', { id: 'sheet-title', tabindex: '-1' }, title), button('关闭', () => el.close(), { class: 'quiet' })), h('div', { class: 'sheet-body' }, body));
    },
  };
}
