// 破壁 Breaker — HUD and menus. Contract: INTERFACE.md. All DOM lives inside `root`.
// Setters are cheap: they cache last values and touch only changed nodes.

const P = {
  heart: '<path fill="currentColor" d="M12 21s-7.2-4.6-9.6-9.1A5.4 5.4 0 0 1 12 6.1a5.4 5.4 0 0 1 9.6 5.8C19.2 16.4 12 21 12 21z"/>',
  bolt: '<path fill="currentColor" d="M13.5 2 4 14h7l-1.5 8L19 10h-7z"/>',
  shield: '<path fill="currentColor" d="M12 2 20 5v6c0 5.2-3.4 9.3-8 11-4.6-1.7-8-5.8-8-11V5z"/>',
  shieldBroken: '<path fill="currentColor" d="M11 2.4 4 5v6c0 5 3.2 9 7.4 10.8L9.8 16l2.6-2.6-2-4.4zM13 2.4 20 5v6c0 5-3.2 9-7.4 10.8l1.6-5-2.2-2.4 2.2-4.6z"/>',
  sword: '<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M20.5 3.5 9 15M6 12l6 6M4 20l3.2-3.2"/>',
  hammer: '<path fill="currentColor" d="M13 3.5 20.5 11 17 14.5 9.5 7z"/><path fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" d="M12.5 11 4 19.5"/>',
  roll: '<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="M20 12a8 8 0 1 1-2.6-5.9M20 3.5V8h-4.5"/>',
  sprint: '<path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="M4 6l6 6-6 6M12 6l6 6-6 6"/>',
  move: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
  eye: '<path fill="none" stroke="currentColor" stroke-width="2" d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3" fill="currentColor"/>',
  rune: '<path fill="currentColor" d="M12 2l2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6z"/>',
  reset: '<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="M4 12a8 8 0 1 0 2.6-5.9M4 3.5V8h4.5"/>',
  pause: '<path fill="currentColor" d="M6 4h4v16H6zM14 4h4v16h-4z"/>',
  play: '<path fill="currentColor" d="M7 4l13 8-13 8z"/>',
  sound: '<path fill="currentColor" d="M3 9v6h4l5 4V5L7 9z"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>',
  star: '<path fill="currentColor" d="M12 2.5l2.9 6.2 6.8.8-5 4.7 1.3 6.7L12 17.6l-6 3.3 1.3-6.7-5-4.7 6.8-.8z"/>',
  flame: '<path fill="currentColor" d="M12 2c.8 3.8 6 6.2 6 12a6 6 0 0 1-12 0c0-3 1.8-4.8 3-7 .8 1.7 1.8 2.8 3 3-.8-2.8-.4-5.6 0-8z"/>',
  clock: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M12 7v5l3.5 2"/>',
  crown: '<path fill="currentColor" d="M3 18.5h18L19.5 7l-4.8 4.2L12 4.5l-2.7 6.7L4.5 7z"/>',
  mouse: '<rect x="6" y="2.5" width="12" height="19" rx="6" fill="none" stroke="currentColor" stroke-width="1.8"/><path stroke="currentColor" stroke-width="1.8" d="M12 2.5V10M6 10h12"/>',
  mouseL: '<path fill="currentColor" d="M12 3.4A5.1 5.1 0 0 0 6.9 8.5V10H12z"/>',
  mouseR: '<path fill="currentColor" d="M12 3.4a5.1 5.1 0 0 1 5.1 5.1V10H12z"/>',
};
function svg(name, cls) {
  const s = document.createElement('span');
  s.className = 'bk-ico' + (cls ? ' ' + cls : '');
  s.setAttribute('aria-hidden', 'true');
  const body = name.split('+').map((n) => P[n] || '').join('');
  s.innerHTML = '<svg viewBox="0 0 24 24" width="1em" height="1em" focusable="false">' + body + '</svg>';
  return s;
}
// Controls: key-caps (or mouse) -> pictogram of the action. Text is only a tiny caption.
const CONTROLS = [
  { keys: ['W', 'A', 'S', 'D'], icon: 'move', cap: '移动', cluster: true },
  { mouse: '', icon: 'eye', cap: '视角' },
  { mouse: 'L', keys: ['J'], icon: 'sword', cap: '轻击' },
  { mouse: 'R', keys: ['K'], icon: 'hammer', cap: '重击' },
  { keys: ['空格'], wide: true, icon: 'roll', cap: '闪避' },
  { keys: ['Shift'], icon: 'sprint', cap: '冲刺' },
  { keys: ['1', '…', '8'], icon: 'rune', cap: '符文', jade: true },
  { keys: ['R'], icon: 'reset', cap: '重置' },
  { keys: ['Esc'], icon: 'pause', cap: '暂停' },
  { keys: ['M'], icon: 'sound', cap: '静音' },
];

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = String(text);
  return n;
}
function num(v, d = 0) { v = Number(v); return Number.isFinite(v) ? v : d; }
function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
function fmtTime(s) {
  s = Math.max(0, Math.floor(num(s)));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function links(parent) {
  const row = el('nav', 'bk-links');
  const a1 = el('a', 'bk-link', '机制说明'); a1.href = '../docs/';
  const a2 = el('a', 'bk-link', '返回首页'); a2.href = '../';
  row.append(a1, a2);
  parent.appendChild(row);
  return row;
}

export function createHUD(root, handlers) {
  const H = handlers || {};
  const call = (name, ...a) => { try { if (typeof H[name] === 'function') H[name](...a); } catch (e) { console.error(e); } };
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (f) => setTimeout(f, 16);

  root.classList.add('bk-root');
  root.textContent = '';

  // ---------- in-game layer ----------
  const play = el('div', 'bk-play');

  // objective (top-left)
  const obj = el('div', 'bk-obj');
  const objMark = el('span', 'bk-obj-mark');
  const objText = el('span', 'bk-obj-text');
  obj.append(objMark, objText);

  // score + combo (top-right)
  const scoreBox = el('div', 'bk-score');
  const scoreRow = el('div', 'bk-score-row');
  const scoreNum = el('span', 'bk-score-num', '0');
  scoreRow.append(svg('star', 'bk-score-ico'), scoreNum);
  scoreRow.setAttribute('aria-label', '分数');
  const comboBox = el('div', 'bk-combo');
  const comboNum = el('span', 'bk-combo-num', '');
  comboBox.append(svg('flame', 'bk-combo-ico'), comboNum);
  comboBox.setAttribute('aria-label', '连击');
  scoreBox.append(scoreRow, comboBox);

  // boss (top-centre)
  const boss = el('div', 'bk-boss');
  const bossHead = el('div', 'bk-boss-head');
  const bossName = el('span', 'bk-boss-name');
  const bossSub = el('span', 'bk-boss-sub');
  bossHead.append(bossName, bossSub);
  const bossTrack = el('div', 'bk-boss-track');
  const bossLag = el('div', 'bk-boss-lag');
  const bossFill = el('div', 'bk-boss-fill');
  const bossShield = el('div', 'bk-boss-shield');
  const bossShieldText = el('span', 'bk-boss-shield-text');
  bossShield.append(svg('shield', 'bk-boss-shield-ico'), bossShieldText);
  bossTrack.append(bossLag, bossFill, bossShield);
  boss.append(bossHead, bossTrack);

  // player (bottom-left)
  const player = el('div', 'bk-player');
  const mkBar = (cls, icon, label) => {
    const wrap = el('div', 'bk-bar ' + cls);
    wrap.setAttribute('aria-label', label);
    const lab = svg(icon, 'bk-bar-lab');
    const track = el('div', 'bk-bar-track');
    const lag = el('div', 'bk-bar-lag');
    const fill = el('div', 'bk-bar-fill');
    track.append(lag, fill);
    wrap.append(lab, track);
    return { wrap, fill, lag };
  };
  const hpBar = mkBar('bk-hp', 'heart', '气血');
  const stBar = mkBar('bk-st', 'bolt', '体力');
  player.append(hpBar.wrap, stBar.wrap);

  // rune panel (bottom-centre)
  const runes = el('div', 'bk-runes');
  const runeHead = el('div', 'bk-runes-head');
  const runeTitle = el('div', 'bk-runes-title');
  const runeRule = el('div', 'bk-runes-rule');
  runeHead.append(svg('rune', 'bk-runes-ico'), runeTitle, runeRule);
  const runeSeq = el('ol', 'bk-runes-seq');
  runeSeq.setAttribute('aria-label', '已施放');
  const runeGrid = el('div', 'bk-runes-grid');
  runes.append(runeHead, runeSeq, runeGrid);
  runeGrid.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('button[data-id]');
    if (b) { call('onRune', b.dataset.id); b.blur(); }
  });

  play.append(obj, scoreBox, boss, player, runes);

  // ---------- fx layers ----------
  const dmgLayer = el('div', 'bk-dmg-layer');
  const toasts = el('div', 'bk-toasts');
  toasts.setAttribute('role', 'status');
  toasts.setAttribute('aria-live', 'polite');
  const flashEl = el('div', 'bk-flash');
  const lbTop = el('div', 'bk-lb bk-lb-top');
  const lbBot = el('div', 'bk-lb bk-lb-bot');
  const intro = el('div', 'bk-intro');
  const introSub = el('div', 'bk-intro-sub');
  const introName = el('div', 'bk-intro-name');
  const introRule = el('div', 'bk-intro-rule');
  intro.append(introSub, introName, introRule);

  // ---------- title ----------
  const title = el('section', 'bk-overlay bk-title');
  title.setAttribute('aria-label', '破壁 Breaker');
  const tCard = el('div', 'bk-title-card');
  const tGlyphs = el('h1', 'bk-title-glyphs');
  const g1 = el('span', 'bk-glyph bk-glyph-a', '破');
  const g2 = el('span', 'bk-glyph bk-glyph-b', '壁');
  const crack = el('span', 'bk-crack');
  tGlyphs.append(g1, g2, crack);
  const tLatin = el('div', 'bk-title-latin', 'Breaker');
  const tStart = el('button', 'bk-btn bk-btn-primary bk-btn-hero');
  tStart.type = 'button';
  tStart.append(svg('play'), el('span', '', '开始'));
  tStart.addEventListener('click', () => call('onStart'));
  const tBest = el('div', 'bk-title-best');
  const tBestNum = el('span', '', '0');
  tBest.append(svg('crown'), tBestNum);
  tBest.setAttribute('aria-label', '最高分');
  const tControls = el('ul', 'bk-controls');
  tControls.setAttribute('aria-label', '操作');
  const cap = (k, extra) => el('kbd', 'bk-cap' + (extra ? ' ' + extra : ''), k);
  for (const c of CONTROLS) {
    const li = el('li', 'bk-ctl' + (c.jade ? ' is-jade' : ''));
    const input = el('span', 'bk-ctl-in' + (c.cluster ? ' is-cluster' : ''));
    if (c.mouse != null) input.appendChild(svg('mouse' + (c.mouse ? '+mouse' + c.mouse : ''), 'bk-mouse'));
    if (c.mouse != null && c.keys) input.appendChild(el('span', 'bk-ctl-or', '/'));
    if (c.keys) for (const k of c.keys) input.appendChild(k === '…' ? el('span', 'bk-ctl-or', '–') : cap(k, c.wide ? 'is-wide' : ''));
    const out = el('span', 'bk-ctl-out');
    out.append(svg(c.icon), el('span', 'bk-ctl-cap', c.cap));
    li.append(input, out);
    tControls.appendChild(li);
  }
  const tFoot = el('div', 'bk-title-foot');
  const tNote = el('p', 'bk-title-note', '符文连招由与子网验证者相同的回放引擎逐步校验。');
  tFoot.appendChild(tNote);
  links(tFoot);
  const tHero = el('div', 'bk-title-hero');
  tHero.append(tGlyphs, tLatin, tStart, tBest);
  tCard.append(tHero, tControls, tFoot);
  title.appendChild(tCard);

  // ---------- pause ----------
  const pause = el('section', 'bk-overlay bk-pause');
  const pCard = el('div', 'bk-panel');
  const pHead = el('h2', 'bk-panel-title');
  pHead.append(svg('pause', 'bk-panel-ico'), el('span', '', '暂停'));
  const pResume = el('button', 'bk-btn bk-btn-primary bk-btn-hero');
  pResume.append(svg('play'), el('span', '', '继续'));
  pResume.type = 'button';
  pResume.addEventListener('click', () => call('onResume'));
  const pMute = el('button', 'bk-btn');
  pMute.append(svg('sound'), el('span', '', '声音 开 / 关'));
  pMute.type = 'button';
  pMute.addEventListener('click', () => call('onToggleMute'));
  const pHint = el('p', 'bk-panel-hint');
  pHint.append(el('kbd', 'bk-cap', 'Esc'), svg('play'), el('kbd', 'bk-cap', 'M'), svg('sound'));
  pCard.append(pHead, pResume, pMute, pHint);
  links(pCard);
  pause.appendChild(pCard);

  // ---------- result ----------
  const result = el('section', 'bk-overlay bk-result');
  const rCard = el('div', 'bk-panel bk-result-card');
  const rSeal = el('div', 'bk-result-seal');
  const rHead = el('h2', 'bk-result-title');
  const rStats = el('dl', 'bk-result-stats');
  const stat = (label, icon) => {
    const row = el('div', 'bk-stat');
    const dd = el('dd', '');
    const dt = el('dt', '');
    dt.append(svg(icon), el('span', 'bk-sr', label));
    row.append(dt, dd);
    rStats.appendChild(row);
    return dd;
  };
  const rScore = stat('分数', 'star'), rTime = stat('用时', 'clock'), rBreaks = stat('破盾', 'shieldBroken'), rBest = stat('最高分', 'crown');
  const rRestart = el('button', 'bk-btn bk-btn-primary bk-btn-hero');
  rRestart.append(svg('reset'), el('span', '', '再战'));
  rRestart.type = 'button';
  rRestart.addEventListener('click', () => call('onRestart'));
  rCard.append(rSeal, rHead, rStats, rRestart);
  links(rCard);
  result.appendChild(rCard);

  root.append(play, dmgLayer, lbTop, lbBot, intro, flashEl, toasts, title, pause, result);

  // ---------- state ----------
  const S = {
    hp: -1, hpMax: -1, st: -1, stMax: -1, low: null,
    boss: undefined, bossName: null, bossSub: null, bossFrac: -1, shielded: null, shieldLabel: null,
    runesKey: null, seqKey: null, hint: undefined, runesShown: false,
    obj: null, score: null, combo: -1, lb: null,
  };
  let runeButtons = new Map();
  let runeIcons = new Map();
  let overlay = null;

  function showOverlay(node, focusBtn) {
    for (const o of [title, pause, result]) o.classList.toggle('is-on', o === node);
    overlay = node;
    root.classList.toggle('has-overlay', !!node);
    if (focusBtn) setTimeout(() => { try { focusBtn.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }, 60);
  }

  function setBar(bar, cur, max, key) {
    const f = clamp01(max > 0 ? cur / max : 0);
    bar.fill.style.transform = 'scaleX(' + f.toFixed(4) + ')';
    // lag bar trails behind on loss
    bar.lag.style.transform = 'scaleX(' + f.toFixed(4) + ')';
    bar.wrap.title = Math.ceil(cur) + ' / ' + Math.ceil(max);
    return f;
  }

  const api = {
    showTitle(info) {
      const best = Math.max(0, Math.floor(num(info && info.best)));
      tBestNum.textContent = best.toLocaleString('zh-CN');
      tBest.classList.toggle('is-empty', best <= 0);
      showOverlay(title, tStart);
      root.classList.add('on-title');
    },
    showPause() { showOverlay(pause, pResume); root.classList.remove('on-title'); },
    hideOverlays() { showOverlay(null); root.classList.remove('on-title'); },

    setPlayer(p) {
      if (!p) return;
      const hp = num(p.hp), hpMax = num(p.hpMax, 1), st = num(p.stamina), stMax = num(p.staminaMax, 1);
      if (hp !== S.hp || hpMax !== S.hpMax) {
        const f = setBar(hpBar, Math.max(0, hp), hpMax);
        if (hp < S.hp && S.hp >= 0) {
          hpBar.wrap.classList.remove('is-hurt'); void hpBar.wrap.offsetWidth; hpBar.wrap.classList.add('is-hurt');
        }
        const low = f < 0.3;
        if (low !== S.low) { hpBar.wrap.classList.toggle('is-low', low); S.low = low; }
        S.hp = hp; S.hpMax = hpMax;
      }
      // stamina: quantize to avoid per-frame style writes for tiny regen deltas
      const stq = Math.round(st * 2) / 2;
      if (stq !== S.st || stMax !== S.stMax) {
        const f = clamp01(stMax > 0 ? stq / stMax : 0);
        stBar.fill.style.transform = 'scaleX(' + f.toFixed(3) + ')';
        stBar.lag.style.transform = 'scaleX(' + f.toFixed(3) + ')';
        stBar.wrap.classList.toggle('is-low', f < 0.2);
        S.st = stq; S.stMax = stMax;
      }
    },

    setBoss(b) {
      if (!b) {
        if (S.boss !== null) { boss.classList.remove('is-on'); S.boss = null; }
        return;
      }
      if (S.boss !== true) { boss.classList.add('is-on'); S.boss = true; }
      const name = String(b.name ?? ''), sub = String(b.subtitle ?? '');
      if (name !== S.bossName) { bossName.textContent = name; S.bossName = name; }
      if (sub !== S.bossSub) { bossSub.textContent = sub; S.bossSub = sub; }
      const frac = Math.round(clamp01(num(b.hpMax) > 0 ? num(b.hp) / num(b.hpMax) : 0) * 1000) / 1000;
      if (frac !== S.bossFrac) {
        bossFill.style.transform = 'scaleX(' + frac + ')';
        bossLag.style.transform = 'scaleX(' + frac + ')';
        if (frac < S.bossFrac) { boss.classList.remove('is-hit'); void boss.offsetWidth; boss.classList.add('is-hit'); }
        S.bossFrac = frac;
      }
      const sh = !!b.shielded, lab = String(b.shieldLabel ?? '');
      if (sh !== S.shielded) { boss.classList.toggle('is-shielded', sh); S.shielded = sh; }
      if (lab !== S.shieldLabel) { bossShieldText.textContent = lab; S.shieldLabel = lab; }
    },

    setRunes(r) {
      if (!r) {
        if (S.runesShown) { runes.classList.remove('is-on'); root.classList.remove('has-runes'); S.runesShown = false; }
        return;
      }
      if (!S.runesShown) { runes.classList.add('is-on'); root.classList.add('has-runes'); S.runesShown = true; }
      const title = String(r.title ?? ''), rule = String(r.rule ?? '');
      if (runeTitle.textContent !== title) runeTitle.textContent = title;
      if (runeRule.textContent !== rule) runeRule.textContent = rule;
      const actions = Array.isArray(r.actions) ? r.actions : [];
      const aKey = actions.map((a) => a && [a.id, a.key, a.label, a.icon].join('\u0001')).join('\u0002');
      if (aKey !== S.runesKey) {
        runeGrid.textContent = '';
        runeButtons = new Map();
        runeIcons = new Map();
        for (const a of actions) {
          if (!a) continue;
          const b = el('button', 'bk-rune');
          b.type = 'button';
          b.dataset.id = String(a.id);
          const k = el('kbd', 'bk-cap bk-rune-key', a.key ?? '');
          const ic = el('span', 'bk-rune-icon', a.icon || '✦');
          ic.setAttribute('aria-hidden', 'true');
          const lb = el('span', 'bk-rune-label', a.label ?? a.id);
          b.append(k, ic, lb);
          b.setAttribute('aria-label', (a.key != null ? a.key + ' ' : '') + (a.label ?? a.id));
          runeGrid.appendChild(b);
          runeButtons.set(String(a.id), b);
          runeIcons.set(String(a.id), a.icon || '✦');
        }
        runes.style.setProperty('--rune-count', String(Math.max(1, actions.length)));
        S.runesKey = aKey; S.hint = undefined;
      }
      const hint = r.hint == null ? null : String(r.hint);
      if (hint !== S.hint) {
        for (const [id, b] of runeButtons) b.classList.toggle('is-hint', id === hint);
        S.hint = hint;
      }
      const seq = Array.isArray(r.sequence) ? r.sequence : [];
      const sKey = seq.map((x) => x && [x.id, x.label, x.ok === false ? 0 : 1].join('\u0001')).join('\u0002') + '\u0003' + hint + '\u0003' + S.runesKey;
      if (sKey !== S.seqKey) {
        const prevLen = S.seqLen || 0;
        runeSeq.textContent = '';
        let n = 0;
        seq.forEach((x) => {
          if (!x) return;
          const li = el('li', 'bk-seq-step' + (x.ok === false ? ' is-bad' : ' is-ok'));
          li.title = String(x.label ?? x.id);
          li.append(el('span', 'bk-seq-icon', runeIcons.get(String(x.id)) || '✦'), el('span', 'bk-seq-l', x.label ?? x.id));
          if (n >= prevLen) li.classList.add('is-new');
          runeSeq.appendChild(li);
          n++;
        });
        // ghost slot: what comes next (the hinted rune) or an empty socket
        const ghost = el('li', 'bk-seq-step bk-seq-ghost');
        ghost.appendChild(el('span', 'bk-seq-icon', hint && runeIcons.has(hint) ? runeIcons.get(hint) : '?'));
        runeSeq.appendChild(ghost);
        S.seqKey = sKey; S.seqLen = n;
      }
    },

    setObjective(text) {
      const t = String(text ?? '');
      if (t === S.obj) return;
      S.obj = t;
      objText.textContent = t;
      obj.classList.toggle('is-empty', !t);
      if (t) { obj.classList.remove('is-new'); void obj.offsetWidth; obj.classList.add('is-new'); }
    },

    setScore(n) {
      const v = Math.floor(num(n));
      if (v === S.score) return;
      S.score = v;
      scoreNum.textContent = v.toLocaleString('zh-CN');
    },

    setCombo(n) {
      const v = Math.max(0, Math.floor(num(n)));
      if (v === S.combo) return;
      const up = v > S.combo;
      S.combo = v;
      comboBox.classList.toggle('is-on', v >= 2);
      comboNum.textContent = v >= 2 ? String(v) : '';
      if (up && v >= 2) { comboBox.classList.remove('is-pop'); void comboBox.offsetWidth; comboBox.classList.add('is-pop'); }
      comboBox.classList.toggle('is-hot', v >= 10);
    },

    toast(text, kind) {
      const k = kind === 'good' || kind === 'bad' ? kind : 'info';
      const t = el('div', 'bk-toast bk-toast-' + k, text ?? '');
      toasts.appendChild(t);
      while (toasts.children.length > 5) toasts.firstChild.remove();
      raf(() => t.classList.add('is-in'));
      setTimeout(() => { t.classList.add('is-out'); setTimeout(() => t.remove(), 320); }, 2200);
    },

    damageNumber(x, y, amount, kind) {
      const k = kind === 'crit' || kind === 'hurt' ? kind : 'hit';
      if (dmgLayer.children.length > 40) dmgLayer.firstChild.remove();
      const a = Math.round(num(amount));
      const d = el('div', 'bk-dmg bk-dmg-' + k, (k === 'hurt' ? '-' : '') + a + (k === 'crit' ? '!' : ''));
      const jitter = (Math.random() - 0.5) * 24;
      d.style.left = (num(x) + jitter).toFixed(1) + 'px';
      d.style.top = num(y).toFixed(1) + 'px';
      dmgLayer.appendChild(d);
      setTimeout(() => d.remove(), k === 'crit' ? 1100 : 900);
    },

    letterbox(on) {
      const v = !!on;
      if (v === S.lb) return;
      S.lb = v;
      root.classList.toggle('is-cine', v);
    },

    bossIntro(info) {
      introName.textContent = String((info && info.name) ?? '');
      introSub.textContent = String((info && info.subtitle) ?? '');
      intro.classList.remove('is-on', 'is-out');
      void intro.offsetWidth;
      intro.classList.add('is-on');
      return new Promise((resolve) => {
        setTimeout(() => intro.classList.add('is-out'), 2050);
        setTimeout(() => { intro.classList.remove('is-on', 'is-out'); resolve(); }, 2600);
      });
    },

    flash(color, ms) {
      const dur = Math.max(60, num(ms, 420));
      flashEl.style.transition = 'none';
      flashEl.style.background = color || '#fff4e6';
      flashEl.style.opacity = reduced ? '0.35' : '0.9';
      void flashEl.offsetWidth;
      flashEl.style.transition = 'opacity ' + dur + 'ms cubic-bezier(.2,.7,.3,1)';
      flashEl.style.opacity = '0';
    },

    showResult(r) {
      r = r || {};
      const win = !!r.win;
      result.classList.toggle('is-win', win);
      result.classList.toggle('is-loss', !win);
      rSeal.textContent = String(r.rank ?? (win ? '破' : '败'));
      rHead.textContent = win ? '壁已破' : '壁未破';
      const score = Math.floor(num(r.score)), best = Math.floor(num(r.best));
      rScore.textContent = score.toLocaleString('zh-CN');
      rTime.textContent = fmtTime(r.timeSec);
      rBreaks.textContent = String(Math.floor(num(r.breaks)));
      rBest.textContent = best.toLocaleString('zh-CN');
      result.classList.toggle('is-record', score > 0 && score >= best);
      showOverlay(result, rRestart);
      root.classList.remove('on-title');
    },
  };
  return api;
}
