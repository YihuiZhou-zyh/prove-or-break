// 智宠擂台 — meta layer: persistent store (key 'pet-arena'), wallet (pbUSD demo coins), energy, simulated on-chain
// ledger, and match settlement where three validators each really replay the match with PetSim.verify.
// No external assets; system fonts; inline SVG.

export const STORE_KEY = 'pet-arena';
export const LEDGER_CAP = 200;
export const YUAN_PER_PBUSD = 7;
export const TOPUP_PRESETS = [10, 50, 200];
export const ENERGY_MAX = 5;
export const ENERGY_REFILL_MS = 3 * 60 * 1000;   // one bolt every 3 minutes, free
export const ENERGY_PRICE = 2;                   // pbUSD to refill to full
export const FEE_PER_MILLE = 3;                  // withdrawal fee 0.3%, rounded up to the next cent
const KEEP_REPLAYS = 40;                         // result rows that keep their full match record
const SETTLED_CAP = 200;                         // record digests remembered so one match is paid once
const WITHDRAW_PRESETS = [{ k: 0.25, l: '25%' }, { k: 0.5, l: '50%' }, { k: 1, l: '全部' }];
const VALIDATORS = ['验证者 甲', '验证者 乙', '验证者 丙'];

/* ---------------- icons ---------------- */
const S = (body, extra) => '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"' + (extra || '') + '>' + body + '</svg>';
export const IC = {
  coin: S('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="5" stroke-width="1.2"/><path d="M12 9.2v5.6M10.2 11h3.6"/>'),
  bolt: S('<path d="M13.5 2.5L5 13.5h6l-1 8 8.5-11h-6z"/>'),
  chain: S('<rect x="3" y="8" width="7" height="8" rx="3.5"/><rect x="14" y="8" width="7" height="8" rx="3.5"/><path d="M10 12h4"/>'),
  egg: S('<path d="M12 3c3.6 0 6.5 5.4 6.5 10a6.5 6.5 0 0 1-13 0C5.5 8.4 8.4 3 12 3z"/><path d="M6.5 12.5l2.5 1.6 2-1.8 2 1.8 2.5-1.8 2 1.4"/>'),
  dumbbell: S('<path d="M6.5 7v10M17.5 7v10M3.5 9.5v5M20.5 9.5v5M6.5 12h11"/>', ' stroke-width="2.4"'),
  spark: S('<path d="M12 3l1.8 5.4L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.6z"/><path d="M18.5 16.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z" stroke-width="1.4"/>'),
  star: S('<path d="M12 2.8l2.6 5.5 6 .8-4.4 4.2 1.1 6-5.3-2.9-5.3 2.9 1.1-6L3.4 9.1l6-.8z"/>'),
  ring: S('<ellipse cx="12" cy="13" rx="9" ry="5"/><ellipse cx="12" cy="13" rx="5" ry="2.6" stroke-width="1.3"/><path d="M3 13v2.5c0 2.8 4 5 9 5s9-2.2 9-5V13"/>'),
  trophy: S('<path d="M7.5 4h9v5a4.5 4.5 0 0 1-9 0z"/><path d="M7.5 6H4.5a3 3 0 0 0 3 4M16.5 6h3a3 3 0 0 1-3 4M12 13.5V17M8.5 20.5h7M9.5 17h5v3.5h-5z"/>'),
  flag: S('<path d="M5 21V3.5"/><path d="M5 4h12.5l-2.6 4 2.6 4H5"/>'),
  topup: S('<path d="M12 3v11"/><path d="M7.5 9.5L12 14l4.5-4.5"/><path d="M4 15v4.5h16V15"/>'),
  withdraw: S('<path d="M12 14V3"/><path d="M7.5 7.5L12 3l4.5 4.5"/><path d="M4 15v4.5h16V15"/>'),
  card: S('<rect x="2.5" y="5.5" width="19" height="13" rx="2.5"/><path d="M2.5 10h19M6 15h4"/>'),
  phone: S('<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M10.5 18.5h3"/><path d="M9.5 9.5l1.8 1.8 3.2-3.4"/>'),
  bnb: S('<path d="M12 3l3 3-3 3-3-3zM6 9l3 3-3 3-3-3zM18 9l3 3-3 3-3-3zM12 15l3 3-3 3-3-3zM12 10.2l1.8 1.8-1.8 1.8-1.8-1.8z"/>', ' stroke-width="1.5"'),
  base: S('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12H13"/>', ' stroke-width="2"'),
  robinhood: S('<path d="M19.5 3.5C11 4.5 6.5 10 5 20.5"/><path d="M19.5 3.5c-1 6-4.5 10.2-11 11.6M19.5 3.5L9.5 12"/>'),
  close: S('<path d="M6 6l12 12M18 6L6 18"/>', ' stroke-width="2.4"'),
  check: S('<path d="M4.5 12.5l5 5L19.5 6.5"/>', ' stroke-width="2.8"'),
  cross: S('<path d="M6 6l12 12M18 6L6 18"/>', ' stroke-width="2.8"'),
  shield: S('<path d="M12 2.8l7.5 3v6c0 4.6-3.2 8.1-7.5 9.4C7.7 19.9 4.5 16.4 4.5 11.8v-6z"/><path d="M8.6 12l2.4 2.4 4.4-4.6"/>'),
  replay: S('<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/><path d="M10.5 9l4 3-4 3z" fill="currentColor"/>'),
  chat: S('<path d="M4 5.5h16v10H10l-4.5 4v-4H4z"/><path d="M8 10.5h8"/>'),
  robot: S('<rect x="5" y="8" width="14" height="11" rx="4"/><path d="M12 8V4.5"/><circle cx="12" cy="3.8" r="1.2"/><circle cx="9.4" cy="13.2" r="1.4" fill="currentColor" stroke="none"/><circle cx="14.6" cy="13.2" r="1.4" fill="currentColor" stroke="none"/>'),
  reset: S('<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/>'),
};

const TYPES = {
  hatch: { l: '孵化', i: 'egg', c: 'ok' }, train: { l: '训练', i: 'dumbbell', c: 'blue' }, style: { l: '换性格', i: 'spark', c: 'blue' },
  skill: { l: '学会技能', i: 'star', c: 'ok' }, enter: { l: '上擂台', i: 'ring' }, result: { l: '对战结果', i: 'trophy' },
  reward: { l: '领取奖励', i: 'coin', c: 'money' }, topup: { l: '充值', i: 'topup', c: 'money' }, withdraw: { l: '提现', i: 'withdraw', c: 'money' },
  energy: { l: '买能量', i: 'bolt', c: 'money' }, prompt: { l: '下达口令', i: 'chat', c: 'blue' },
};
// actions the autopilot may take; only these get the (Agent) tag. It never tops up or withdraws.
const AGENT_TYPES = { train: 1, skill: 1, enter: 1, result: 1, reward: 1, energy: 1 };
export const SOURCES = [
  { id: 'card', l: '银行卡', i: 'card', fiat: true },
  { id: 'phone', l: '手机支付', i: 'phone', fiat: true },
  { id: 'bnb', l: 'BNB Chain', i: 'bnb' },
  { id: 'base', l: 'Base', i: 'base' },
  { id: 'robinhood', l: 'Robinhood Chain', i: 'robinhood' },
];

/* ---------------- helpers ---------------- */
const Sim = () => (typeof window !== 'undefined' && window.PetSim) || (typeof globalThis !== 'undefined' && globalThis.PetSim) || null;
function fnv(str) { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return ('0000000' + (h >>> 0).toString(16)).slice(-8); }
const hashOf = (s) => { const P = Sim(); return P && P.hash ? P.hash(s) : fnv(s); };
export const fmt = (cents) => { const v = Math.max(0, Math.round(cents)); return v % 100 === 0 ? String(v / 100) : (v / 100).toFixed(2); };
const toInt = (n) => (Number.isFinite(+n) ? Math.floor(+n) : 0);
const isCents = (n) => Number.isSafeInteger(n) && n > 0;

function h(tag, cls, attrs, kids) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (attrs) for (const k in attrs) { if (k === 'text') el.textContent = attrs[k]; else if (k === 'html') el.innerHTML = attrs[k]; else el.setAttribute(k, attrs[k]); }
  if (kids) for (const c of kids) if (c) el.appendChild(c);
  return el;
}
const ico = (name, cls) => h('span', 'pm-ico' + (cls ? ' ' + cls : ''), { html: IC[name] || IC.chain, 'aria-hidden': 'true' });

/** Fighters are stored compactly: rivals by id, nets/tapes verbatim (JSON round-trips doubles exactly). */
export function encodeFighter(f) {
  const P = Sim();
  if (f && f.kind === 'net' && P && P.rivals) {
    const gh = P.genomeHash(f.genome);
    for (const r of P.rivals) if (r.fighter && P.genomeHash(r.fighter.genome) === gh && String(r.fighter.skills) === String(f.skills || [])) return { rival: r.id };
  }
  return f;
}
export function decodeFighter(f) {
  if (f && f.rival) { const P = Sim(); const r = P && P.rivals && P.rivals.find((x) => x.id === f.rival); return r ? r.fighter : null; }
  return f;
}
export function decodeRecord(r) { if (!r) return null; const a = decodeFighter(r.a), b = decodeFighter(r.b); return a && b ? Object.assign({}, r, { a, b }) : null; }

function freshState() {
  return {
    v: 1, cents: 0, block: 0, salt: fnv(String(Math.random()) + Date.now()), ledger: [],
    totals: { topup: {}, withdrawn: 0, fees: 0, earned: 0 }, lastSource: 'card',
    pet: null, energy: { n: ENERGY_MAX, t: Date.now() }, ladder: { beaten: {} }, settled: [], muted: false, guide: 0, matches: 0,
  };
}
export function loadState(storage) {
  const s = freshState();
  try {
    const raw = storage && storage.getItem(STORE_KEY);
    if (!raw) return s;
    const d = JSON.parse(raw);
    if (!d || typeof d !== 'object') return s;
    s.cents = Math.max(0, toInt(d.cents));
    s.block = Math.max(0, toInt(d.block));
    if (typeof d.salt === 'string') s.salt = d.salt;
    if (Array.isArray(d.ledger)) s.ledger = d.ledger.filter((r) => r && typeof r.type === 'string' && typeof r.hash === 'string').slice(-LEDGER_CAP);
    if (d.totals && typeof d.totals === 'object') {
      if (d.totals.topup && typeof d.totals.topup === 'object') for (const k in d.totals.topup) s.totals.topup[k] = Math.max(0, toInt(d.totals.topup[k]));
      for (const k of ['withdrawn', 'fees', 'earned']) s.totals[k] = Math.max(0, toInt(d.totals[k]));
    }
    if (SOURCES.some((x) => x.id === d.lastSource)) s.lastSource = d.lastSource;
    if (d.pet && typeof d.pet === 'object' && Array.isArray(d.pet.genome) && typeof d.pet.name === 'string') s.pet = Object.assign({}, d.pet, { skills: Array.isArray(d.pet.skills) ? d.pet.skills.filter((x) => typeof x === 'string') : [] });
    if (d.energy && typeof d.energy === 'object') s.energy = { n: Math.max(0, Math.min(ENERGY_MAX, toInt(d.energy.n))), t: toInt(d.energy.t) || Date.now() };
    if (d.ladder && d.ladder.beaten && typeof d.ladder.beaten === 'object') s.ladder.beaten = Object.assign({}, d.ladder.beaten);
    if (Array.isArray(d.settled)) s.settled = d.settled.filter((x) => typeof x === 'string').slice(-SETTLED_CAP);
    s.muted = !!d.muted; s.guide = Math.max(0, toInt(d.guide)); s.matches = Math.max(0, toInt(d.matches));
  } catch (e) { /* storage unavailable or corrupt: start fresh */ }
  return s;
}

/* ---------------- main ---------------- */
export function createMeta(root, deps) {
  deps = deps || {};
  const audio = deps.audio;
  const sfx = (n) => { try { audio && audio.sfx && audio.sfx(n); } catch (e) { /* ignore */ } };
  const storage = deps.noStorage ? null : (() => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; } })();
  const st = loadState(storage);
  const now = deps.now || (() => Date.now());
  let panel = null, panelEl = null, settle = null, saveTimer = 0, lastFocus = null, agentOn = false, stale = false;
  const reduced = () => { try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; } };

  function flush() { if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; } if (!storage || stale) return; try { storage.setItem(STORE_KEY, JSON.stringify(st)); } catch (e) { /* full or blocked */ } }
  function save() { if (saveTimer || !storage) return; saveTimer = setTimeout(flush, 250); }
  // only unsaved changes: a needless write would reload the other tabs
  try { window.addEventListener('pagehide', () => { if (saveTimer) flush(); }); } catch (e) { /* no window */ }
  // another tab wrote the store: this tab's state is stale, so stop saving (pagehide included) and reload
  function onOtherTab(e) {
    if (!storage || stale || e.key !== STORE_KEY) return;
    stale = true;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; }
    try { location.reload(); } catch (err) { /* ignore */ }
  }
  try { window.addEventListener('storage', onOtherTab); } catch (e) { /* no window */ }

  /* ---- DOM: chips ---- */
  root.classList.add('pm-root');
  const walletNum = h('span', 'pm-chip-num', { text: fmt(st.cents) });
  const walletChip = h('button', 'pm-chip pm-chip-wallet', { type: 'button', 'aria-label': '钱包' }, [ico('coin', 'pm-chip-ico'), walletNum, h('span', 'pm-chip-unit', { text: 'pbUSD' })]);
  const energyNum = h('span', 'pm-chip-num', { text: '' });
  const energyRing = h('span', 'pm-energy-ring');
  const energyChip = h('button', 'pm-chip pm-chip-energy', { type: 'button', 'aria-label': '能量' }, [ico('bolt', 'pm-chip-ico'), energyNum, energyRing]);
  const tickIco = h('span', 'pm-ico pm-tick-ico', { 'aria-hidden': 'true' });
  const tickLabel = h('span', 'pm-tick-label');
  const tickHash = h('span', 'pm-tick-hash');
  const ticker = h('button', 'pm-tick', { type: 'button', 'aria-label': '链上记录（模拟）' }, [h('span', 'pm-tick-dot'), tickIco, tickLabel, h('span', 'pm-tick-sim', { text: '模拟' }), tickHash]);
  const bar = h('div', 'pm-bar', { role: 'toolbar', 'aria-label': '钱包、能量、链上记录' }, [walletChip, energyChip, ticker]);
  const layer = h('div', 'pm-layer');
  root.appendChild(bar); root.appendChild(layer);
  walletChip.addEventListener('click', () => openPanel('wallet'));
  energyChip.addEventListener('click', () => openPanel('energy'));
  ticker.addEventListener('click', () => openPanel('ledger'));

  let tickType = '';
  function paintTicker() {
    const r = st.ledger[st.ledger.length - 1];
    if (!r) { tickIco.innerHTML = IC.chain; tickLabel.textContent = '链上'; tickHash.textContent = '#0'; ticker.className = 'pm-tick'; tickType = ''; return; }
    const t = TYPES[r.type] || { l: r.type, i: 'chain' };
    if (tickType !== r.type) { tickType = r.type; tickIco.innerHTML = IC[t.i]; }
    ticker.className = 'pm-tick' + (t.c ? ' is-' + t.c : '');
    tickLabel.textContent = t.l; tickHash.textContent = '#' + r.block + ' ' + r.hash.slice(0, 8);
    ticker.classList.remove('is-pulse'); void ticker.offsetWidth; ticker.classList.add('is-pulse');
  }
  let shownCents = st.cents;
  function paintWallet() {
    walletNum.textContent = fmt(st.cents);
    if (shownCents !== st.cents) { pop(walletChip, st.cents > shownCents ? 'is-up' : 'is-down'); shownCents = st.cents; }
  }
  function pop(el, cls) { el.classList.remove('is-up', 'is-down'); void el.offsetWidth; el.classList.add(cls); setTimeout(() => el.classList.remove(cls), 700); }

  /* ---- energy ---- */
  function energy() {
    const e = st.energy, t = now();
    if (e.n >= ENERGY_MAX) { e.t = t; return e.n; }
    const gained = Math.floor((t - e.t) / ENERGY_REFILL_MS);
    if (gained > 0) { e.n = Math.min(ENERGY_MAX, e.n + gained); e.t = e.n >= ENERGY_MAX ? t : e.t + gained * ENERGY_REFILL_MS; } // not saved: recomputed on load
    return e.n;
  }
  function energyNextMs() { energy(); return st.energy.n >= ENERGY_MAX ? 0 : Math.max(0, ENERGY_REFILL_MS - (now() - st.energy.t)); }
  function spendEnergy() { if (energy() <= 0) return false; if (st.energy.n >= ENERGY_MAX) st.energy.t = now(); st.energy.n--; paintEnergy(); save(); return true; }
  function buyEnergy() {
    if (energy() >= ENERGY_MAX) return null;
    if (!debit(ENERGY_PRICE * 100)) return null;
    st.energy.n = ENERGY_MAX; st.energy.t = now(); paintEnergy(); sfx('coin');
    return record('energy', '-' + ENERGY_PRICE + ' pbUSD，能量补满 ' + ENERGY_MAX);
  }
  function paintEnergy() {
    const n = energy();
    energyNum.textContent = n + '/' + ENERGY_MAX;
    energyChip.classList.toggle('is-empty', n === 0);
    const k = n >= ENERGY_MAX ? 1 : 1 - energyNextMs() / ENERGY_REFILL_MS;
    energyRing.style.setProperty('--k', String(k));
    energyRing.style.display = n >= ENERGY_MAX ? 'none' : '';
  }
  const energyTimer = setInterval(() => { try { paintEnergy(); } catch (e) { /* ignore */ } }, 1000);

  /* ---- ledger ---- */
  let ledgerList = null;
  function record(type, detail, extra) {
    const t = String(type || 'tx'); let d = detail == null ? '' : String(detail);
    const byAgent = agentOn && AGENT_TYPES[t] === 1;
    if (byAgent) d = '(Agent) ' + d;
    const block = ++st.block;
    const hash = '0x' + hashOf(t + '|' + d + '|' + block + '|' + st.salt) + hashOf(st.salt + block + t);
    const r = { block, hash, type: t, detail: d, time: now() };
    if (byAgent) r.agent = 1;
    if (extra && extra.rec) {
      r.rec = { a: encodeFighter(extra.rec.a), b: encodeFighter(extra.rec.b), seed: extra.rec.seed, winner: extra.rec.winner, ticks: extra.rec.ticks, digest: extra.rec.digest };
      if (extra.rec.mirror) r.rec.mirror = true;
      r.digest = extra.rec.digest;
    }
    st.ledger.push(r);
    if (st.ledger.length > LEDGER_CAP) st.ledger.splice(0, st.ledger.length - LEDGER_CAP);
    // bound storage: only the newest KEEP_REPLAYS results keep their full replay data
    let kept = 0;
    for (let i = st.ledger.length - 1; i >= 0; i--) if (st.ledger[i].rec) { kept++; if (kept > KEEP_REPLAYS) delete st.ledger[i].rec; }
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
    const li = h('li', 'pm-row' + (t.c ? ' is-' + t.c : '') + (isNew ? ' is-new' : '') + (r.agent ? ' is-agent' : ''), null, [
      ico(r.agent ? 'robot' : t.i, 'pm-row-ico'),
      h('span', 'pm-row-main', null, [h('span', 'pm-row-label', { text: t.l }), r.detail ? h('span', 'pm-row-detail', { text: r.detail }) : null]),
      h('span', 'pm-row-block', { text: '#' + r.block }),
      h('span', 'pm-row-hash', { text: r.hash.slice(0, 10) }),
    ]);
    if (r.type === 'result' && r.rec) {
      const vb = h('button', 'pm-replay', { type: 'button', 'aria-label': '重放验证' }, [ico('replay'), h('span', null, { text: '重放验证' })]);
      vb.addEventListener('click', (e) => {
        e.stopPropagation();
        vb.disabled = true; vb.lastChild.textContent = '重放中';
        setTimeout(() => {
          const ok = verifyRecord(r.rec);
          vb.className = 'pm-replay ' + (ok ? 'is-ok' : 'is-bad');
          vb.firstChild.innerHTML = ok ? IC.check : IC.cross;
          vb.lastChild.textContent = ok ? '一致' : '不一致';
          sfx(ok ? 'stamp' : 'nope');
        }, 30);
      });
      li.appendChild(vb);
      li.classList.add('has-replay');
    }
    return li;
  }
  function verifyRecord(rec) {
    const P = Sim(); if (!P) return false;
    try { const d = decodeRecord(rec); return !!(d && P.verify(d)); } catch (e) { return false; }
  }

  /* ---- money ---- */
  function credit(cents) { if (!isCents(cents) || !Number.isSafeInteger(st.cents + cents)) return 0; st.cents += cents; paintWallet(); save(); return cents; }
  function debit(cents) { if (!isCents(cents) || cents > st.cents) return false; st.cents -= cents; paintWallet(); save(); return true; }
  function topup(sourceId, amount) {
    const src = SOURCES.find((x) => x.id === sourceId); const amt = toInt(amount);
    if (!src || !credit(amt * 100)) return null;
    st.totals.topup[src.id] = (st.totals.topup[src.id] || 0) + amt * 100;
    st.lastSource = src.id; sfx('coin');
    return record('topup', '+' + amt + ' pbUSD ← ' + src.l + (src.fiat ? '（¥' + amt * YUAN_PER_PBUSD + '）' : '（1:1 铸造）'));
  }
  function withdrawQuote(frac) {
    const amt = frac >= 1 ? st.cents : Math.floor(st.cents * frac);
    const fee = Math.ceil(amt * FEE_PER_MILLE / 1000);
    return { amt, fee, out: amt - fee, gas: 0 };
  }
  function withdraw(destId, frac) {
    const dst = SOURCES.find((x) => x.id === destId); const q = withdrawQuote(frac);
    if (!dst || !debit(q.amt)) return null;
    st.totals.withdrawn += q.out; st.totals.fees += q.fee; st.lastSource = dst.id; sfx('uiSelect');
    return record('withdraw', '-' + fmt(q.amt) + ' pbUSD → ' + dst.l + '，到手 ' + fmt(q.out) + (dst.fiat ? '（¥' + fmt(q.out * YUAN_PER_PBUSD) + '）' : '') + '，手续费 ' + fmt(q.fee) + '，gas 0');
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
    const titles = { wallet: ['coin', '钱包'], ledger: ['chain', '链上记录'], energy: ['bolt', '能量'] };
    const head = h('div', 'pm-head', null, [ico(titles[kind][0], 'pm-head-ico'), h('h2', 'pm-head-title', { text: titles[kind][1] }), close]);
    const card = h('div', 'pm-card pm-card-' + kind, { role: 'dialog', 'aria-modal': 'true', 'aria-label': titles[kind][1] }, [head, body]);
    const scrim = h('div', 'pm-scrim', null, [card]);
    scrim.addEventListener('click', (e) => { if (e.target === scrim) closePanel(); });
    panelEl = scrim; layer.appendChild(scrim);
    root.classList.add('has-panel');
    if (kind === 'wallet') renderWallet(body, 'in');
    else if (kind === 'energy') renderEnergy(body);
    else renderLedger(body);
    try { close.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }
  function closePanel(silent) {
    if (!panel) return;
    panel = null; ledgerList = null;
    if (panelEl) panelEl.remove(); panelEl = null;
    root.classList.remove('has-panel');
    if (!silent) { sfx('uiMove'); try { lastFocus && lastFocus.focus && lastFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  }

  function renderLedger(body) {
    body.textContent = '';
    body.appendChild(h('p', 'pm-note pm-note-top', { text: '演示里这是模拟账本；正式版每一行都是子网上的一笔免 gas 交易。' }));
    const list = h('ol', 'pm-ledger', { 'aria-label': '记录，最新在上' });
    for (let i = st.ledger.length - 1; i >= 0; i--) list.appendChild(ledgerRow(st.ledger[i], false));
    if (!st.ledger.length) list.appendChild(h('li', 'pm-empty', { text: '还没有记录。' }));
    body.appendChild(list);
    ledgerList = list;
    body.appendChild(resetControl());
  }
  function resetControl() {
    let armed = false;
    const b = h('button', 'pm-reset', { type: 'button' }, [ico('reset'), h('span', null, { text: '重置' })]);
    b.addEventListener('click', () => {
      if (!armed) { armed = true; b.lastChild.textContent = '再点一次，清空一切'; b.classList.add('is-armed'); setTimeout(() => { armed = false; b.lastChild.textContent = '重置'; b.classList.remove('is-armed'); }, 3000); return; }
      stale = true; // or the page would write the old state back while it reloads
      try { storage && storage.removeItem(STORE_KEY); } catch (e) { /* ignore */ }
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; }
      if (deps.onReset) { stale = false; deps.onReset(); } else try { location.reload(); } catch (e) { /* ignore */ }
    });
    return b;
  }

  function renderEnergy(body) {
    body.textContent = '';
    const n = energy();
    const bolts = h('div', 'pm-bolts');
    for (let i = 0; i < ENERGY_MAX; i++) bolts.appendChild(ico('bolt', 'pm-bolt' + (i < n ? ' is-on' : '')));
    body.appendChild(bolts);
    if (n < ENERGY_MAX) {
      const mins = Math.ceil(energyNextMs() / 60000);
      body.appendChild(h('p', 'pm-via', { text: '每 3 分钟免费回 1 格，下一格约 ' + mins + ' 分钟' }));
      const go = h('button', 'pm-go', { type: 'button' }, [ico('bolt', 'pm-go-ico'), h('span', null, { text: '补满' }), h('span', 'pm-go-cost', null, [ico('coin'), h('span', null, { text: String(ENERGY_PRICE) })])]);
      if (st.cents < ENERGY_PRICE * 100) go.classList.add('is-off');
      go.addEventListener('click', () => {
        if (st.cents < ENERGY_PRICE * 100) { sfx('nope'); openPanel('wallet'); return; }
        if (buyEnergy()) { renderEnergy(body); setTimeout(() => closePanel(true), 500); }
      });
      body.appendChild(go);
    } else body.appendChild(h('p', 'pm-via', { text: '能量满了，去训练吧' }));
    body.appendChild(h('p', 'pm-note', { text: '演示币，不是真钱，不连接钱包或支付。' }));
  }

  function renderWallet(body, tab, flash) {
    body.textContent = '';
    body.appendChild(h('div', 'pm-bal', null, [ico('coin', 'pm-bal-ico'), h('span', 'pm-bal-num', { text: fmt(st.cents) }), h('span', 'pm-bal-unit', { text: 'pbUSD' })]));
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
        ? (src.fiat ? '1 pbUSD = ¥' + YUAN_PER_PBUSD + '（模拟持牌通道）' : src.l + ' 稳定币 1:1 铸成 pbUSD（模拟跨链）')
        : (src.fiat ? '换回人民币到' + src.l + '（模拟）' : '1:1 换回 ' + src.l + ' 稳定币（模拟）') }));
      if (tab === 'in') {
        const grid = h('div', 'pm-amt-grid');
        TOPUP_PRESETS.forEach((n) => {
          const b = h('button', 'pm-amt', { type: 'button' }, [h('span', 'pm-amt-n', { text: '+' + n }), h('span', 'pm-amt-u', { text: src.fiat ? '¥' + n * YUAN_PER_PBUSD : 'pbUSD' })]);
          b.addEventListener('click', () => { const r = topup(sel, n); if (r) renderWallet(body, 'in', { text: '+' + n + ' pbUSD', r }); });
          grid.appendChild(b);
        });
        amounts.appendChild(grid);
      } else {
        const list = h('div', 'pm-out-list');
        WITHDRAW_PRESETS.forEach((p) => {
          const q = withdrawQuote(p.k);
          const b = h('button', 'pm-out', { type: 'button' }, [
            h('span', 'pm-out-k', { text: p.l }), h('span', 'pm-out-amt', { text: fmt(q.amt) }),
            h('span', 'pm-out-q', { text: '到手 ' + fmt(q.out) + (src.fiat ? '（¥' + fmt(q.out * YUAN_PER_PBUSD) + '）' : '') + ' · 手续费 ' + fmt(q.fee) + ' (0.3%) · gas 0' }),
          ]);
          if (q.amt <= 0) b.disabled = true;
          b.addEventListener('click', () => { if (b.disabled) return; const amt = q.amt; const r = withdraw(sel, p.k); if (r) renderWallet(body, 'out', { text: '-' + fmt(amt) + ' pbUSD', r }); });
          list.appendChild(b);
        });
        amounts.appendChild(list);
      }
    }
    paintSrc(); paintAmts();
    body.appendChild(srcRow); body.appendChild(amounts);
    if (flash) body.appendChild(h('p', 'pm-done', null, [ico('check', 'pm-done-ico'), h('span', null, { text: flash.text }), h('span', 'pm-done-hash', { text: '#' + flash.r.block + ' ' + flash.r.hash.slice(0, 10) })]));
    body.appendChild(h('p', 'pm-note', { text: '演示币，不是真钱，不连接钱包或支付。玩免费、免 gas，只有提现收 0.3%。' }));
    body.appendChild(resetControl());
  }

  /* ---- settlement: three validators each replay the match with PetSim.verify ---- */
  function validate(record) {
    const P = Sim();
    return VALIDATORS.map((name) => {
      let ok = false;
      try { ok = !!(P && P.verify(record)); } catch (e) { ok = false; }
      return { name, ok };
    });
  }
  /** opts: {reward (pbUSD int), label, win, beat (rival id to mark beaten)} -> Promise<{verified, passed, reward, duplicate}> */
  function settleMatch(record, opts) {
    opts = opts || {};
    return new Promise((resolve) => {
      let rows = [], passed = 0, verified = false, reward = 0, duplicate = false;
      try {
        rows = validate(record);
        passed = rows.filter((v) => v.ok).length;
        verified = passed * 2 > rows.length;
        duplicate = verified && st.settled.indexOf(record.digest) >= 0;
        if (verified && !duplicate) {
          st.settled.push(record.digest);
          if (st.settled.length > SETTLED_CAP) st.settled.splice(0, st.settled.length - SETTLED_CAP);
          reward = Math.max(0, toInt(opts.reward));
          if (reward > 0 && !credit(reward * 100)) reward = 0;
          // same synchronous turn as the credit: a reload during the animation cannot claim the first win again
          if (opts.beat) st.ladder.beaten[opts.beat] = true;
          save();
          if (reward > 0) { st.totals.earned += reward * 100; record_reward(reward, passed, rows.length, opts.label); }
        }
      } catch (e) { reward = 0; }
      const out = { verified, passed, total: rows.length, reward, duplicate };
      if (deps.headlessSettle) { resolve(out); return; }
      try { showSettle(rows, out, opts, () => resolve(out)); } catch (e) { settle = null; resolve(out); }
    });
  }
  function record_reward(reward, passed, total, label) { record('reward', '+' + reward + ' pbUSD，' + passed + '/' + total + ' 验证者通过' + (label ? '，' + label : '')); }

  function showSettle(rows, result, opts, done) {
    if (panel) closePanel(true);
    const step = reduced() ? 120 : 420;
    const list = h('ol', 'pm-vals');
    const marks = rows.map((v) => {
      const m = h('span', 'pm-val-mark', { 'aria-hidden': 'true' });
      const spin = h('span', 'pm-val-spin', { 'aria-hidden': 'true' });
      list.appendChild(h('li', 'pm-val', null, [ico('shield', 'pm-val-ico'), h('span', 'pm-val-name', { text: v.name }), spin, m]));
      return { m, spin, v };
    });
    const big = h('div', 'pm-reward' + (result.reward > 0 ? '' : ' is-zero'), null, [ico('coin', 'pm-reward-ico'), h('span', 'pm-reward-n', { text: '+' + result.reward }), h('span', 'pm-reward-u', { text: 'pbUSD' })]);
    const sub = h('p', 'pm-settle-sub', { text: !result.verified ? '重放对不上，这局不算' : result.duplicate ? '这局已经结算过了' : result.reward > 0 ? (opts.label || '') : (opts.win ? '' : '下次加油') });
    const card = h('div', 'pm-settle', { role: 'dialog', 'aria-modal': 'true', 'aria-label': '验证者重放' }, [
      h('div', 'pm-settle-head', null, [ico('replay', 'pm-head-ico'), h('h2', 'pm-head-title', { text: '重放验证' })]),
      list, big, sub, h('p', 'pm-note', { text: '三位验证者各自把这局完整重放一遍，结果一致才发奖。（演示：验证者和链上记账是模拟的，奖励是演示币）' })]);
    const scrim = h('div', 'pm-scrim pm-scrim-settle', null, [card]);
    layer.appendChild(scrim); root.classList.add('has-panel');
    let finished = false; const timers = [];
    const finish = () => {
      if (finished) return; finished = true; timers.forEach(clearTimeout);
      scrim.remove(); settle = null; root.classList.remove('has-panel'); done();
    };
    settle = { finish };
    scrim.addEventListener('click', () => { if (big.classList.contains('is-in')) finish(); });
    marks.forEach((x, i) => timers.push(setTimeout(() => {
      x.spin.remove();
      x.m.innerHTML = x.v.ok ? IC.check : IC.cross;
      x.m.className = 'pm-val-mark is-in ' + (x.v.ok ? 'is-ok' : 'is-bad');
      sfx(x.v.ok ? 'stamp' : 'nope');
    }, step * (i + 1))));
    const revealAt = step * (marks.length + 1);
    timers.push(setTimeout(() => { big.classList.add('is-in'); if (result.reward > 0) sfx('coin'); }, revealAt));
    timers.push(setTimeout(finish, Math.max(2600, revealAt + 1800)));
  }

  function onKey(e) {
    if (!panel && !settle) return;
    e.stopPropagation();
    if (e.key === 'Escape' || e.key === 'Esc') { e.preventDefault(); if (settle) settle.finish(); else closePanel(); }
    else if (settle && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); settle.finish(); }
  }
  try { window.addEventListener('keydown', onKey, true); } catch (e) { /* no window */ }

  function setMode(m) { root.dataset.mode = m; if (m !== 'home' && panel) closePanel(true); }

  paintTicker(); paintWallet(); paintEnergy();

  return {
    st, save, flush, record, credit, debit, topup, withdraw, withdrawQuote,
    energy, energyNextMs, spendEnergy, buyEnergy, settleMatch, verifyRecord, setMode,
    openPanel, closePanel,
    setAgent(on) { agentOn = !!on; },
    isPanelOpen() { return !!(panel || settle); },
    get balance() { return st.cents / 100; },
    dispose() { clearInterval(energyTimer); },
  };
}
