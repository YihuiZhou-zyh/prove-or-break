// 破壁 Breaker — meta layer: wallet (pbUSD demo coins), simulated on-chain ledger, the player's robot (miner agent),
// and run settlement by validators who replay the run with the real engine (window.PoB).
// Contract: INTERFACE.md, "Addendum: meta layer". No external assets; system fonts; inline SVG.
import { BOSSES } from './tasks.js';

export const AGENT_COST = 5;

const STORE_KEY = 'pob-meta';
const LEDGER_CAP = 200;
const YUAN_PER_PBUSD = 7;
const TOPUP_PRESETS = [10, 50, 200];
const WITHDRAW_PRESETS = [{ k: 0.25, l: '25%' }, { k: 0.5, l: '50%' }, { k: 1, l: '全部' }];

/* ---------------- icons (24x24, stroke = currentColor) ---------------- */
const S = (body, extra) => '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"' + (extra || '') + '>' + body + '</svg>';
const IC = {
  coin: S('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="5" stroke-width="1.2"/><path d="M12 9.2v5.6M10.2 11h3.6"/>'),
  robot: S('<rect x="5" y="8" width="14" height="11" rx="2"/><path d="M12 8V4.5"/><circle cx="12" cy="3.8" r="1.1"/><circle cx="9.3" cy="13" r="1.3" fill="currentColor" stroke="none"/><circle cx="14.7" cy="13" r="1.3" fill="currentColor" stroke="none"/><path d="M9.5 16.3h5M3 12.5v3M21 12.5v3"/>'),
  chain: S('<rect x="3" y="8" width="6" height="8"/><rect x="15" y="8" width="6" height="8"/><path d="M9 12h6"/>'),
  enter: S('<path d="M5 21V4.5L14 3v18"/><path d="M14 5h5v16M3 21h18"/><circle cx="11.3" cy="12.5" r=".9" fill="currentColor" stroke="none"/>'),
  strike: S('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.2"/><path d="M12 1.5v4M12 18.5v4M1.5 12h4M18.5 12h4"/>'),
  misfire: S('<circle cx="12" cy="12" r="8.5"/><path d="M8.8 8.8l6.4 6.4M15.2 8.8l-6.4 6.4"/>'),
  break: S('<path d="M12 2.8l7.5 3v6c0 4.6-3.2 8.1-7.5 9.4C7.7 19.9 4.5 16.4 4.5 11.8v-6z"/><path d="M12.6 3.3l-2.3 6 3.4 1.8-2.4 6.5"/>'),
  kill: S('<path d="M4 4l10.5 10.5M20 4L9.5 14.5"/><path d="M13 17l4 4M11 17l-4 4M15.5 15.5l2.5-2.5M8.5 15.5L6 13"/>'),
  finish: S('<path d="M5 21V3.5"/><path d="M5 4h12.5l-2.6 4 2.6 4H5"/>'),
  topup: S('<path d="M12 3v11"/><path d="M7.5 9.5L12 14l4.5-4.5"/><path d="M4 15v4.5h16V15"/>'),
  withdraw: S('<path d="M12 14V3"/><path d="M7.5 7.5L12 3l4.5 4.5"/><path d="M4 15v4.5h16V15"/>'),
  reward: S('<path d="M12 2.8l2.6 5.5 6 .8-4.4 4.2 1.1 6-5.3-2.9-5.3 2.9 1.1-6L3.4 9.1l6-.8z"/>'),
  card: S('<rect x="2.5" y="5.5" width="19" height="13" rx="2"/><path d="M2.5 10h19M6 15h4"/>'),
  phone: S('<rect x="6.5" y="2.5" width="11" height="19" rx="2.2"/><path d="M10.5 18.5h3"/><path d="M9.5 9.5l1.8 1.8 3.2-3.4"/>'),
  bnb: S('<path d="M12 3l3 3-3 3-3-3zM6 9l3 3-3 3-3-3zM18 9l3 3-3 3-3-3zM12 15l3 3-3 3-3-3zM12 10.2l1.8 1.8-1.8 1.8-1.8-1.8z"/>', ' stroke-width="1.5"'),
  base: S('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12H13"/>', ' stroke-width="2"'),
  robinhood: S('<path d="M19.5 3.5C11 4.5 6.5 10 5 20.5"/><path d="M19.5 3.5c-1 6-4.5 10.2-11 11.6M19.5 3.5L9.5 12"/>'),
  turtle: S('<path d="M4.5 15.5c0-4.3 3.3-7.5 7.5-7.5s7.5 3.2 7.5 7.5z"/><path d="M9 8.8l1.7 3.4h2.6L15 8.8M8 15.5l2.7-3.3M16 15.5l-2.7-3.3"/><path d="M19.5 13.2c1.4-.2 2.5.4 2.5 1.4 0 .7-.6 1-1.4 1"/><path d="M6.5 15.5v2.5M17.5 15.5v2.5"/>'),
  bolt: S('<path d="M13.5 2.5L5 13.5h6l-1 8 8.5-11h-6z"/>'),
  lock: S('<rect x="5" y="10.5" width="14" height="10" rx="1.6"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/><path d="M12 14.5v2.5"/>'),
  sword: S('<path d="M14.5 3.5H20.5V9.5L9.5 20.5 3.5 14.5z" stroke-width="1.5"/><path d="M6.5 11.5l6 6"/>'),
  close: S('<path d="M6 6l12 12M18 6L6 18"/>', ' stroke-width="2.2"'),
  check: S('<path d="M4.5 12.5l5 5L19.5 6.5"/>', ' stroke-width="2.6"'),
  cross: S('<path d="M6 6l12 12M18 6L6 18"/>', ' stroke-width="2.6"'),
  dash: S('<path d="M6 12h12"/>', ' stroke-width="2.6"'),
  shield: S('<path d="M12 2.8l7.5 3v6c0 4.6-3.2 8.1-7.5 9.4C7.7 19.9 4.5 16.4 4.5 11.8v-6z"/><path d="M8.6 12l2.4 2.4 4.4-4.6"/>'),
};

const TYPES = {
  enter: { l: '进入金库', i: 'enter' }, strike: { l: '击中符印', i: 'strike', c: 'ok' }, misfire: { l: '打错符印', i: 'misfire', c: 'bad' },
  break: { l: '打碎护盾', i: 'break', c: 'ok' }, kill: { l: '击败守卫', i: 'kill', c: 'ok' }, finish: { l: '结束', i: 'finish' },
  topup: { l: '充值', i: 'topup', c: 'money' }, withdraw: { l: '提现', i: 'withdraw', c: 'money' },
  agent: { l: '机器人出发', i: 'robot', c: 'blue' }, reward: { l: '领取奖励', i: 'reward', c: 'money' },
};
const SOURCES = [
  { id: 'card', l: '银行卡', i: 'card', fiat: true },
  { id: 'phone', l: '手机支付', i: 'phone', fiat: true },
  { id: 'bnb', l: 'BNB Chain', i: 'bnb' },
  { id: 'base', l: 'Base', i: 'base' },
  { id: 'robinhood', l: 'Robinhood Chain', i: 'robinhood' },
];
const PROMPTS = {
  steady: { l: '稳稳来', i: 'turtle', text: '先看清护盾的规则，一步一步来，没把握就不出手。' },
  fast: { l: '快快冲', i: 'bolt', text: '直接用学会的招式，越快打碎护盾越好。' },
};

/* ---------------- helpers ---------------- */
const P = () => (typeof window !== 'undefined' && window.PoB) || null;
function fnv(str) { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return ('0000000' + (h >>> 0).toString(16)).slice(-8); }
const hashOf = (s) => { const E = P(); return E && E.hash ? E.hash(s) : fnv(s); };
const fmt = (cents) => { const v = Math.max(0, Math.round(cents)); return v % 100 === 0 ? String(v / 100) : (v / 100).toFixed(2); };
const toInt = (n) => (Number.isFinite(+n) ? Math.floor(+n) : 0);

function h(tag, cls, attrs, kids) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (attrs) for (const k in attrs) { if (k === 'text') el.textContent = attrs[k]; else if (k === 'html') el.innerHTML = attrs[k]; else el.setAttribute(k, attrs[k]); }
  if (kids) for (const c of kids) if (c) el.appendChild(c);
  return el;
}
const ico = (name, cls) => h('span', 'pm-ico' + (cls ? ' ' + cls : ''), { html: IC[name] || IC.chain, 'aria-hidden': 'true' });

function freshState() {
  return { v: 1, cents: 0, block: 0, salt: fnv(String(Math.random()) + Date.now()), ledger: [],
    agent: { prompt: 'steady', skills: [] }, totals: { topup: {}, withdrawn: 0, fees: 0, earned: 0 }, lastSource: 'card' };
}
function loadState() {
  const s = freshState();
  try {
    const raw = typeof localStorage !== 'undefined' && localStorage.getItem(STORE_KEY);
    if (!raw) return s;
    const d = JSON.parse(raw);
    if (d && typeof d === 'object') {
      s.cents = Math.max(0, toInt(d.cents));
      s.block = Math.max(0, toInt(d.block));
      if (typeof d.salt === 'string') s.salt = d.salt;
      if (Array.isArray(d.ledger)) s.ledger = d.ledger.filter((r) => r && typeof r.type === 'string').slice(-LEDGER_CAP);
      if (d.agent) {
        s.agent.prompt = d.agent.prompt === 'fast' ? 'fast' : 'steady';
        if (Array.isArray(d.agent.skills)) s.agent.skills = d.agent.skills.filter((k) => BOSSES.some((b) => b.key === k));
      }
      if (d.totals && typeof d.totals === 'object') {
        if (d.totals.topup && typeof d.totals.topup === 'object') for (const k in d.totals.topup) s.totals.topup[k] = Math.max(0, toInt(d.totals.topup[k]));
        for (const k of ['withdrawn', 'fees', 'earned']) s.totals[k] = Math.max(0, toInt(d.totals[k]));
      }
      if (SOURCES.some((x) => x.id === d.lastSource)) s.lastSource = d.lastSource;
    }
  } catch (e) { /* storage unavailable or corrupt: start fresh */ }
  return s;
}

/* ---------------- main ---------------- */
export function createMeta(root, deps) {
  const audio = deps && deps.audio;
  const sfx = (n) => { try { audio && audio.sfx && audio.sfx(n); } catch (e) { /* ignore */ } };
  const st = loadState();
  const fresh = new Set();               // skills learnt since the agent panel was last seen
  let agentCb = null, mode = 'title', panel = null, panelEl = null, lastFocus = null, settle = null;
  let saveTimer = 0;
  const reduced = () => { try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; } };

  function save() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = 0; try { localStorage.setItem(STORE_KEY, JSON.stringify(st)); } catch (e) { /* no storage */ } }, 300);
  }

  /* ---- DOM: root + bar ---- */
  root.classList.add('pm-root');
  root.classList.add('is-title');
  const walletNum = h('span', 'pm-chip-num', { text: fmt(st.cents) });
  const walletChip = h('button', 'pm-chip pm-chip-wallet', { type: 'button', 'aria-label': '钱包' },
    [ico('coin', 'pm-chip-ico'), walletNum, h('span', 'pm-chip-unit', { text: 'pbUSD' })]);
  const skillNum = h('span', 'pm-chip-num', { text: String(st.agent.skills.length) });
  const agentChip = h('button', 'pm-chip pm-chip-agent', { type: 'button', 'aria-label': '我的机器人' },
    [ico('robot', 'pm-chip-ico'), skillNum, h('span', 'pm-chip-unit', { text: '招' })]);
  const tickIco = h('span', 'pm-ico pm-tick-ico', { 'aria-hidden': 'true' });
  const tickLabel = h('span', 'pm-tick-label');
  const tickHash = h('span', 'pm-tick-hash');
  const ticker = h('button', 'pm-tick', { type: 'button', 'aria-label': '链上记录' },
    [h('span', 'pm-tick-dot'), tickIco, tickLabel, tickHash]);
  const bar = h('div', 'pm-bar', { role: 'toolbar', 'aria-label': '钱包、机器人、链上记录' }, [walletChip, agentChip, ticker]);
  const layer = h('div', 'pm-layer');
  root.appendChild(bar); root.appendChild(layer);
  let tickType = '';
  function paintTicker() {
    const r = st.ledger[st.ledger.length - 1];
    if (!r) { if (tickType !== '_') { tickType = '_'; tickIco.innerHTML = IC.chain; tickLabel.textContent = '链上记录'; tickHash.textContent = '#0'; ticker.className = 'pm-tick'; } return; }
    const t = TYPES[r.type] || { l: r.type, i: 'chain' };
    if (tickType !== r.type) { tickType = r.type; tickIco.innerHTML = IC[t.i]; ticker.className = 'pm-tick' + (t.c ? ' is-' + t.c : ''); }
    tickLabel.textContent = t.l;
    tickHash.textContent = r.hash;
  }
  paintTicker();
  if (st.ledger.length) {
    const r = st.ledger[st.ledger.length - 1];
    ticker.setAttribute('title', '#' + r.block + ' ' + r.hash);
  }
  let shownCents = st.cents;
  function paintWallet() {
    if (shownCents === st.cents) return;
    const up = st.cents > shownCents; shownCents = st.cents;
    walletNum.textContent = fmt(st.cents);
    pop(walletChip, up ? 'is-up' : 'is-down');
  }
  function paintSkills() {
    skillNum.textContent = String(st.agent.skills.length);
    agentChip.classList.toggle('is-new', fresh.size > 0);
  }
  function pop(el, cls) {
    el.classList.remove('is-up'); el.classList.remove('is-down');
    void el.offsetWidth; el.classList.add(cls);
    setTimeout(() => el.classList.remove(cls), 700);
  }
  walletChip.addEventListener('click', () => openPanel('wallet'));
  agentChip.addEventListener('click', () => openPanel('agent'));
  ticker.addEventListener('click', () => openPanel('ledger'));

  /* ---- ledger ---- */
  let ledgerList = null;
  function record(type, detail) {
    const t = String(type || 'tx'); const d = detail == null ? '' : String(detail);
    const block = ++st.block;
    const hash = '0x' + hashOf(t + d + block + st.salt);
    const r = { block, hash, type: t, detail: d, time: Date.now() };
    st.ledger.push(r);
    if (st.ledger.length > LEDGER_CAP) st.ledger.splice(0, st.ledger.length - LEDGER_CAP);
    paintTicker();
    if (ledgerList) {
      const first = ledgerList.firstChild;
      if (first && first.classList.contains('pm-empty')) first.remove();
      ledgerList.insertBefore(ledgerRow(r, true), ledgerList.firstChild);
      while (ledgerList.children.length > LEDGER_CAP) ledgerList.lastChild.remove();
    }
    save();
    return { hash, block };
  }
  function ledgerRow(r, isNew) {
    const t = TYPES[r.type] || { l: r.type, i: 'chain' };
    return h('li', 'pm-row' + (t.c ? ' is-' + t.c : '') + (isNew ? ' is-new' : ''), null, [
      ico(t.i, 'pm-row-ico'),
      h('span', 'pm-row-main', null, [h('span', 'pm-row-label', { text: t.l }), r.detail ? h('span', 'pm-row-detail', { text: r.detail }) : null]),
      h('span', 'pm-row-block', { text: '#' + r.block }),
      h('span', 'pm-row-hash', { text: r.hash }),
    ]);
  }

  /* ---- money ---- */
  function credit(cents) { st.cents = Math.max(0, st.cents + Math.max(0, Math.round(cents))); paintWallet(); save(); }
  function debit(cents) { const c = Math.round(cents); if (c <= 0 || c > st.cents) return false; st.cents -= c; paintWallet(); save(); return true; }
  function topup(sourceId, amount) {
    const src = SOURCES.find((x) => x.id === sourceId); const amt = toInt(amount);
    if (!src || amt <= 0) return null;
    credit(amt * 100);
    st.totals.topup[src.id] = (st.totals.topup[src.id] || 0) + amt * 100;
    st.lastSource = src.id;
    sfx('pickup');
    return record('topup', '+' + amt + ' pbUSD ← ' + src.l + (src.fiat ? '（¥' + amt * YUAN_PER_PBUSD + '）' : '（1:1 铸造）'));
  }
  function withdrawQuote(frac) {
    const amt = frac >= 1 ? st.cents : Math.floor(st.cents * frac);
    const feeRate = (P() && P().REDEEM_FEE) || 0.003;
    const fee = Math.round(amt * feeRate);
    return { amt, fee, out: amt - fee };
  }
  function withdraw(destId, frac) {
    const dst = SOURCES.find((x) => x.id === destId); const q = withdrawQuote(frac);
    if (!dst || q.amt <= 0 || q.amt > st.cents) return null;
    if (!debit(q.amt)) return null;
    st.totals.withdrawn += q.out; st.totals.fees += q.fee;
    st.lastSource = dst.id;
    sfx('uiSelect');
    return record('withdraw', '-' + fmt(q.amt) + ' pbUSD → ' + dst.l + '，到手 ' + fmt(q.out) + (dst.fiat ? '（¥' + fmt(q.out * YUAN_PER_PBUSD) + '）' : '') + '，手续费 ' + fmt(q.fee));
  }

  /* ---- agent ---- */
  function canAgentRun() {
    if (!st.agent.skills.length) return { ok: false, why: '机器人还没学会招式：先自己打碎一次护盾' };
    if (st.cents < AGENT_COST * 100) return { ok: false, why: '还差 ' + fmt(AGENT_COST * 100 - st.cents) + ' pbUSD：充值，或自己赢一局' };
    return { ok: true };
  }
  function startAgentRun() {
    if (!canAgentRun().ok) return false;
    if (!debit(AGENT_COST * 100)) return false;
    record('agent', '-' + AGENT_COST + ' pbUSD，' + PROMPTS[st.agent.prompt].l + '，会 ' + st.agent.skills.length + ' 招');
    return true;
  }
  function learnSkill(key) {
    if (!BOSSES.some((b) => b.key === key) || st.agent.skills.includes(key)) return;
    st.agent.skills.push(key); fresh.add(key); paintSkills(); save();
  }

  /* ---- panels ---- */
  function openPanel(kind) {
    if (settle) return;
    sfx('uiSelect');
    if (panel) closePanel(true);
    lastFocus = (typeof document !== 'undefined' && document.activeElement) || null;
    panel = kind;
    const close = h('button', 'pm-x', { type: 'button', 'aria-label': '关闭', html: IC.close });
    close.addEventListener('click', () => closePanel());
    const body = h('div', 'pm-body');
    const titles = { wallet: ['coin', '钱包'], agent: ['robot', '我的机器人'], ledger: ['chain', '链上记录'] };
    const head = h('div', 'pm-head', null, [ico(titles[kind][0], 'pm-head-ico'), h('h2', 'pm-head-title', { text: titles[kind][1] }), close]);
    const card = h('div', 'pm-card pm-card-' + kind, { role: 'dialog', 'aria-modal': 'true', 'aria-label': titles[kind][1] }, [head, body]);
    const scrim = h('div', 'pm-scrim', null, [card]);
    scrim.addEventListener('click', (e) => { if (e.target === scrim) closePanel(); });
    panelEl = scrim; layer.appendChild(scrim);
    root.classList.add('has-panel');
    if (kind === 'wallet') renderWallet(body, 'in');
    else if (kind === 'agent') renderAgent(body);
    else renderLedger(body);
    try { close.focus(); } catch (e) { /* ignore */ }
  }
  function closePanel(silent) {
    if (!panel) return;
    panel = null; ledgerList = null;
    if (panelEl) panelEl.remove(); panelEl = null;
    root.classList.remove('has-panel');
    if (!silent) { sfx('uiMove'); try { lastFocus && lastFocus.focus && lastFocus.focus(); } catch (e) { /* ignore */ } }
  }

  function renderLedger(body) {
    body.textContent = '';
    body.appendChild(h('p', 'pm-note', { text: '演示用的模拟账本。正式版里每一行都是子网链上的一笔免 gas 交易。' }));
    const list = h('ol', 'pm-ledger', { 'aria-label': '记录，最新在上' });
    for (let i = st.ledger.length - 1; i >= 0; i--) list.appendChild(ledgerRow(st.ledger[i], false));
    if (!st.ledger.length) list.appendChild(h('li', 'pm-empty', { text: '还没有记录。进金库打一局，每一下都会记在这里。' }));
    body.appendChild(list);
    ledgerList = list;
  }

  function renderWallet(body, tab, flash) {
    body.textContent = '';
    const bal = h('div', 'pm-bal', null, [ico('coin', 'pm-bal-ico'), h('span', 'pm-bal-num', { text: fmt(st.cents) }), h('span', 'pm-bal-unit', { text: 'pbUSD' })]);
    body.appendChild(bal);
    const tabs = h('div', 'pm-tabs', { role: 'tablist' });
    [['in', 'topup', '充值'], ['out', 'withdraw', '提现']].forEach(([id, ic, l]) => {
      const b = h('button', 'pm-tab' + (tab === id ? ' is-on' : ''), { type: 'button', role: 'tab', 'aria-selected': String(tab === id) }, [ico(ic, 'pm-tab-ico'), h('span', null, { text: l })]);
      b.addEventListener('click', () => { if (tab !== id) { sfx('uiMove'); renderWallet(body, id); } });
      tabs.appendChild(b);
    });
    body.appendChild(tabs);
    let sel = st.lastSource;
    const srcRow = h('div', 'pm-srcs', { role: 'radiogroup', 'aria-label': tab === 'in' ? '从哪里来' : '到哪里去' });
    const amounts = h('div', 'pm-amts');
    const srcBtns = SOURCES.map((s) => {
      const b = h('button', 'pm-src' + (s.fiat ? ' is-fiat' : ' is-chain'), { type: 'button', role: 'radio' }, [ico(s.i, 'pm-src-ico'), h('span', 'pm-src-l', { text: s.l })]);
      b.addEventListener('click', () => { sel = s.id; sfx('uiMove'); paintSrc(); paintAmts(); });
      srcRow.appendChild(b); return b;
    });
    function paintSrc() { SOURCES.forEach((s, i) => { srcBtns[i].classList.toggle('is-on', s.id === sel); srcBtns[i].setAttribute('aria-checked', String(s.id === sel)); }); }
    function paintAmts() {
      amounts.textContent = '';
      const src = SOURCES.find((x) => x.id === sel);
      amounts.appendChild(h('p', 'pm-via', { text: tab === 'in'
        ? (src.fiat ? '经持牌充值机构，按 1 pbUSD = ¥' + YUAN_PER_PBUSD + ' 换成 pbUSD（模拟）' : src.l + ' 上的稳定币跨过来，1:1 铸成 pbUSD')
        : (src.fiat ? '经持牌机构换回人民币，到你的' + src.l + '（模拟）' : '1:1 换回 ' + src.l + ' 上的稳定币') }));
      if (tab === 'in') {
        const grid = h('div', 'pm-amt-grid');
        TOPUP_PRESETS.forEach((n) => {
          const b = h('button', 'pm-amt', { type: 'button' }, [h('span', 'pm-amt-n', { text: '+' + n }), h('span', 'pm-amt-u', { text: src.fiat ? '¥' + n * YUAN_PER_PBUSD : 'pbUSD' })]);
          b.addEventListener('click', () => { const r = topup(sel, n); if (r) renderWallet(body, 'in', { text: '+' + n + ' pbUSD 已到账', r }); });
          grid.appendChild(b);
        });
        amounts.appendChild(grid);
      } else {
        const list = h('div', 'pm-out-list');
        WITHDRAW_PRESETS.forEach((p) => {
          const q = withdrawQuote(p.k);
          const b = h('button', 'pm-out', { type: 'button' }, [
            h('span', 'pm-out-k', { text: p.l }),
            h('span', 'pm-out-amt', { text: fmt(q.amt) }),
            h('span', 'pm-out-q', { text: '到手 ' + fmt(q.out) + (src.fiat ? '（¥' + fmt(q.out * YUAN_PER_PBUSD) + '）' : '') + '，手续费 ' + fmt(q.fee) + ' (0.3%)，gas 0' }),
          ]);
          if (q.amt <= 0) b.disabled = true;
          b.addEventListener('click', () => { if (b.disabled) return; const amt = q.amt; const r = withdraw(sel, p.k); if (r) renderWallet(body, 'out', { text: '-' + fmt(amt) + ' pbUSD 已提出', r }); });
          list.appendChild(b);
        });
        amounts.appendChild(list);
        if (st.cents <= 0) amounts.appendChild(h('p', 'pm-why', { text: '余额是 0：先充值，或进金库赢一局。' }));
      }
    }
    paintSrc(); paintAmts();
    body.appendChild(srcRow); body.appendChild(amounts);
    if (flash) body.appendChild(h('p', 'pm-done', null, [ico('check', 'pm-done-ico'), h('span', null, { text: flash.text }), h('span', 'pm-done-hash', { text: '#' + flash.r.block + ' ' + flash.r.hash })]));
    body.appendChild(h('p', 'pm-note', { text: '演示币，不是真钱，不连接钱包或支付。玩免费、免 gas，只有提现收 0.3%。' }));
  }

  function renderAgent(body) {
    body.textContent = '';
    body.appendChild(h('p', 'pm-lede', { text: '它是你在子网上的矿工：替你进金库，结果同样由验证者重放核对。' }));
    const skills = h('div', 'pm-skills');
    BOSSES.forEach((b) => {
      const on = st.agent.skills.includes(b.key);
      const c = h('div', 'pm-skill' + (on ? ' is-on' : ' is-locked') + (fresh.has(b.key) ? ' is-fresh' : ''), { 'aria-label': b.name + (on ? '：已学会' : '：未学会，先自己打碎它的护盾') }, [
        h('span', 'pm-skill-emo', { text: (b.runes[0] && b.runes[0].icon) || '◆', 'aria-hidden': 'true' }),
        h('span', 'pm-skill-name', { text: b.name }),
        on ? ico('check', 'pm-skill-mark') : h('span', 'pm-skill-mark pm-skill-lock', { 'aria-hidden': 'true' }, [ico('sword'), ico('lock', 'pm-lock-ov')]),
      ]);
      skills.appendChild(c);
    });
    body.appendChild(skills);
    fresh.clear(); paintSkills();
    const prompts = h('div', 'pm-prompts', { role: 'radiogroup', 'aria-label': '打法' });
    const pBtns = {};
    for (const id of ['steady', 'fast']) {
      const p = PROMPTS[id];
      const b = h('button', 'pm-prompt pm-prompt-' + id, { type: 'button', role: 'radio' }, [ico(p.i, 'pm-prompt-ico'), h('span', 'pm-prompt-l', { text: p.l }), h('span', 'pm-prompt-q', { text: '“' + p.text + '”' })]);
      b.addEventListener('click', () => { st.agent.prompt = id; sfx('uiMove'); save(); paintPrompts(); });
      pBtns[id] = b; prompts.appendChild(b);
    }
    function paintPrompts() { for (const id in pBtns) { pBtns[id].classList.toggle('is-on', st.agent.prompt === id); pBtns[id].setAttribute('aria-checked', String(st.agent.prompt === id)); } }
    paintPrompts();
    body.appendChild(prompts);
    const can = canAgentRun();
    const go = h('button', 'pm-go', { type: 'button' }, [ico('robot', 'pm-go-ico'), h('span', 'pm-go-l', { text: '机器人代打' }), h('span', 'pm-go-cost', null, [ico('coin'), h('span', null, { text: String(AGENT_COST) })])]);
    if (!can.ok) go.classList.add('is-off');
    go.setAttribute('aria-disabled', String(!can.ok));
    const why = h('p', 'pm-why', { text: can.ok ? '' : can.why });
    go.addEventListener('click', () => {
      const c = canAgentRun();
      if (!c.ok) { why.textContent = c.why; sfx('nope'); pop(why, 'is-up'); return; }
      if (!startAgentRun()) return;
      closePanel(true);
      try { agentCb && agentCb(); } catch (e) { /* game error is not ours */ }
    });
    body.appendChild(go); body.appendChild(why);
    if (!can.ok) {
      const fix = st.agent.skills.length
        ? h('button', 'pm-fix', { type: 'button' }, [ico('topup'), h('span', null, { text: '去充值' })])
        : null;
      if (fix) { fix.addEventListener('click', () => openPanel('wallet')); body.appendChild(fix); }
    }
  }

  /* ---- settlement ---- */
  function verify(breaks) {
    const E = P(); const vals = (E && E.VALIDATORS && E.VALIDATORS.length ? E.VALIDATORS : [{ name: 'Validator A' }, { name: 'Validator B' }, { name: 'Validator C' }]).slice(0, 3);
    return vals.map((v) => {
      const ok = breaks.map((b) => {
        try { return !!(E && b && Array.isArray(b.seq) && E.replay(E.makeTask(b.key, b.variant), b.seq).broken); } catch (e) { return false; }
      });
      return { name: v.name || String(v.id || 'Validator'), ok };
    });
  }
  function settleRun(run) {
    return new Promise((resolve) => {
      let result = { reward: 0, passed: 0, total: 3 };
      let rows = [];
      try {
        const r = run || {};
        const breaks = Array.isArray(r.breaks) ? r.breaks : [];
        rows = verify(breaks);
        result.total = rows.length;
        // a break counts when a majority of validators replay it as broken
        let verified = 0;
        for (let i = 0; i < breaks.length; i++) if (rows.filter((v) => v.ok[i]).length * 2 > rows.length) verified++;
        result.passed = breaks.length ? rows.filter((v) => v.ok.every(Boolean)).length : 0;
        let reward = 0;
        if (verified > 0) reward = 4 * verified + (r.win ? 8 : 0) + Math.min(8, Math.max(0, Math.floor(toInt(r.score) / 400)));
        result.reward = reward;
        result.verified = verified;
        if (reward > 0) { credit(reward * 100); st.totals.earned += reward * 100; }
        record('reward', '+' + reward + ' pbUSD，' + result.passed + '/' + result.total + ' 验证者通过，' + verified + ' 面护盾' + (r.byAgent ? '，机器人代打' : ''));
        sfx(reward > 0 ? 'pickup' : 'uiMove');
      } catch (e) {
        result = { reward: 0, passed: 0, total: 3 };
      }
      const out = { reward: result.reward, passed: result.passed, total: result.total };
      try { showSettle(rows, result, run, () => resolve(out)); } catch (e) { settle = null; resolve(out); }
    });
  }
  function showSettle(rows, result, run, done) {
    if (panel) closePanel(true);
    const step = reduced() ? 120 : 350;
    const list = h('ol', 'pm-vals');
    const marks = rows.map((v) => {
      const m = h('span', 'pm-val-mark', { 'aria-hidden': 'true' });
      const cnt = h('span', 'pm-val-cnt', { text: '' });
      list.appendChild(h('li', 'pm-val', null, [ico('shield', 'pm-val-ico'), h('span', 'pm-val-name', { text: v.name }), cnt, m]));
      return { m, cnt, v };
    });
    const big = h('div', 'pm-reward' + (result.reward > 0 ? '' : ' is-zero'), null, [h('span', 'pm-reward-n', { text: '+' + result.reward }), h('span', 'pm-reward-u', { text: 'pbUSD' })]);
    const sub = h('p', 'pm-settle-sub', { text: result.verified > 0 ? result.verified + ' 面护盾经重放确认' + (run && run.byAgent ? '，机器人代打' : '') : '这局没有可核对的破盾，没有奖励' });
    const card = h('div', 'pm-settle', { role: 'dialog', 'aria-modal': 'true', 'aria-label': '验证者核对' }, [
      h('div', 'pm-settle-head', null, [ico('chain', 'pm-head-ico'), h('h2', 'pm-head-title', { text: '验证者重放核对' })]),
      list, big, sub, h('p', 'pm-note', { text: '每位验证者用同一引擎把你的符印顺序重放一遍。点一下继续。' })]);
    const scrim = h('div', 'pm-scrim pm-scrim-settle', null, [card]);
    layer.appendChild(scrim); root.classList.add('has-panel');
    let finished = false; const timers = [];
    const finish = () => {
      if (finished) return; finished = true; timers.forEach(clearTimeout);
      scrim.remove(); settle = null; root.classList.remove('has-panel'); done();
    };
    settle = { finish };
    scrim.addEventListener('click', finish);
    marks.forEach((x, i) => timers.push(setTimeout(() => {
      const n = x.v.ok.length; const good = x.v.ok.filter(Boolean).length;
      const pass = n > 0 && good === n;
      x.m.innerHTML = n === 0 ? IC.dash : pass ? IC.check : IC.cross;
      x.m.className = 'pm-val-mark is-in ' + (n === 0 ? 'is-none' : pass ? 'is-ok' : 'is-bad');
      x.cnt.textContent = n ? good + '/' + n : '—';
      if (n) sfx(pass ? 'rune' : 'runeFail');
    }, step * (i + 1))));
    const revealAt = step * (marks.length + 1);
    timers.push(setTimeout(() => big.classList.add('is-in'), revealAt));
    timers.push(setTimeout(finish, Math.max(2500, revealAt + 1200)));
  }

  /* ---- keyboard: capture on window so the game never sees keys while a panel is open ---- */
  function onKey(e) {
    if (!panel && !settle) return;
    e.stopPropagation();
    if (e.key === 'Escape' || e.key === 'Esc') { e.preventDefault(); if (settle) settle.finish(); else closePanel(); }
    else if (settle && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); settle.finish(); }
  }
  try { window.addEventListener('keydown', onKey, true); } catch (e) { /* no window */ }

  function setMode(m) {
    if (m === mode) return;
    root.classList.remove('is-' + mode); mode = m; root.classList.add('is-' + m);
    if (m === 'cinematic' && panel) closePanel(true);
  }

  return {
    record,
    get balance() { return st.cents / 100; },
    get agent() { return st.agent; },
    learnSkill, canAgentRun, startAgentRun, settleRun, setMode,
    onRequestAgentRun(cb) { agentCb = typeof cb === 'function' ? cb : null; },
    isPanelOpen() { return !!(panel || settle); },
    // test/debug surface (not part of the game contract)
    _debug: { topup, withdraw, withdrawQuote, openPanel, closePanel, state: st, flush() { if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; } try { localStorage.setItem(STORE_KEY, JSON.stringify(st)); } catch (e) { /* none */ } } },
  };
}
