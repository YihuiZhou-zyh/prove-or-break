// 智宠擂台 — DOM screens. Icons + motion first; every label is 2-4 characters.
// createUI(root, handlers) -> API used by game.js.

/* ---------------- icons ---------------- */
const S = (body, extra) => '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"' + (extra || '') + '>' + body + '</svg>';
export const UI_IC = {
  dumbbell: S('<path d="M6.5 6.5v11M17.5 6.5v11M3.5 9.5v5M20.5 9.5v5M6.5 12h11"/>', ' stroke-width="2.6"'),
  trophy: S('<path d="M7.5 4h9v5a4.5 4.5 0 0 1-9 0z"/><path d="M7.5 6H4.5a3 3 0 0 0 3 4M16.5 6h3a3 3 0 0 1-3 4M12 13.5V17M8.5 20.5h7M9.5 17h5v3.5h-5z"/>'),
  brain: S('<path d="M9 4.5a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 4.5 3 3 0 0 0 3 2.5V4.5zM15 4.5a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 4.5 3 3 0 0 1-3 2.5V4.5z"/><path d="M9 9.5h-1.5M9 14h-2M15 9.5h1.5M15 14h2"/>'),
  joy: S('<rect x="3" y="8" width="18" height="10" rx="5"/><path d="M8 11v4M6 13h4"/><circle cx="15.5" cy="12" r="1" fill="currentColor"/><circle cx="17.5" cy="14.5" r="1" fill="currentColor"/>'),
  sound: S('<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>'),
  mute: S('<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>'),
  close: S('<path d="M6 6l12 12M18 6L6 18"/>', ' stroke-width="2.6"'),
  back: S('<path d="M14.5 5.5L8 12l6.5 6.5"/>', ' stroke-width="2.6"'),
  lock: S('<rect x="5" y="10.5" width="14" height="10" rx="3"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>'),
  check: S('<path d="M4.5 12.5l5 5L19.5 6.5"/>', ' stroke-width="3"'),
  coin: S('<circle cx="12" cy="12" r="8.5"/><path d="M12 9.2v5.6M10.2 11h3.6"/>'),
  bolt: S('<path d="M13.5 2.5L5 13.5h6l-1 8 8.5-11h-6z"/>'),
  tap: S('<path d="M9 11V5.5a1.8 1.8 0 0 1 3.6 0V11"/><path d="M12.6 10.5v-1a1.8 1.8 0 0 1 3.6 0v1.5M16.2 11a1.8 1.8 0 0 1 3.3 1V15a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-2.7L4.6 15a1.8 1.8 0 0 1 2.9-2.1L9 14.5"/>'),
  ff: S('<path d="M3.5 6l8 6-8 6zM12.5 6l8 6-8 6z" fill="currentColor" stroke="none"/>'),
  stop: S('<rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" stroke="none"/>'),
  // styles
  brave: S('<path d="M12 21c-4 0-6.5-2.8-6.5-6.2 0-3.2 2.4-5 3.2-8.3 1.6 1.2 2.3 2.8 2.3 4.4 1-1.6 2.4-4 1.8-7.4 3.6 2.2 6.2 6.5 6.2 11.2 0 3.6-2.8 6.3-7 6.3z"/>'),
  steady: S('<path d="M2.5 19.5L9 8l3.5 5.5L15 10l6.5 9.5z"/><path d="M7.4 11l1.6 1.5L10.6 11"/>'),
  tricky: S('<path d="M12 12a2 2 0 1 1 2-2c0 2.8-2.2 5-5 5a5 5 0 0 1-5-5 8 8 0 0 1 8-8 8 8 0 0 1 8 8c0 6-5 10-11 10"/>'),
  // skills
  dash: S('<path d="M2.5 8h6M1.5 12h7M2.5 16h6"/><circle cx="15.5" cy="12" r="5.5"/><path d="M14 10.5l2 1.5-2 1.5"/>'),
  brace: S('<path d="M7 4.5h10l-1.5 7h-7z"/><path d="M8.5 11.5L6 20M15.5 11.5L18 20M3.5 20.5h17"/>'),
  feint: S('<path d="M4.5 18c0-7 5-11 12-11"/><path d="M13.5 4l3 3-3 3"/><circle cx="18.5" cy="17" r="2.5" stroke-dasharray="2 2"/>'),
  // moods
  chase: S('<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="3" fill="currentColor"/><path d="M12 1.5v4M12 18.5v4M1.5 12h4M18.5 12h4"/>'),
  push: S('<path d="M3 12h9M8.5 7.5L13 12l-4.5 4.5"/><path d="M16 5v14M20 7v10"/>', ' stroke-width="2.6"'),
  dodge: S('<path d="M4 19c1-7 5-9 9-9h6.5"/><path d="M16.5 6.5L20 10l-3.5 3.5"/><path d="M4 5h3M3 9h3"/>'),
  recover: S('<path d="M20.5 3.5v17"/><path d="M16 12H4.5M8.5 8L4.5 12l4 4"/><path d="M14 6.5v0.5M14 9.5v2" stroke-width="2.4"/>'),
  center: S('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/>'),
  cheer: S('<path d="M12 3l1.8 5.4L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.6z"/>'),
  robot: S('<rect x="5" y="8" width="14" height="11" rx="4"/><path d="M12 8V4.5"/><circle cx="12" cy="3.8" r="1.2"/><circle cx="9.4" cy="13.2" r="1.4" fill="currentColor" stroke="none"/><circle cx="14.6" cy="13.2" r="1.4" fill="currentColor" stroke="none"/><path d="M3 12.5v3M21 12.5v3"/>'),
  send: S('<path d="M4 12l16-8-6 16-2.5-6.5z"/><path d="M11.5 13.5L20 4"/>'),
  chat: S('<path d="M4 5.5h16v10H10l-4.5 4v-4H4z"/><path d="M8 10.5h8"/>'),
};
const MOOD_COL = { chase: '#8f9cff', push: '#e9f4a4', dodge: '#96e6b8', recover: '#ff8fa3', center: '#f2f2f2' };

function h(tag, cls, attrs, kids) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (attrs) for (const k in attrs) { if (k === 'text') el.textContent = attrs[k]; else if (k === 'html') el.innerHTML = attrs[k]; else el.setAttribute(k, attrs[k]); }
  if (kids) for (const c of kids) if (c) el.appendChild(c);
  return el;
}
const ico = (name, cls) => h('span', 'ui-ico' + (cls ? ' ' + cls : ''), { html: UI_IC[name] || '', 'aria-hidden': 'true' });

/** Flat SVG portrait of a pet (cards, plates). */
export function portrait(look, css, expr) {
  const c = css || '#e4f59a', E = look.ears || 'none';
  let ears = '';
  if (E === 'cat') ears = `<path d="M14 22 L18 6 L28 17 Z" fill="${c}"/><path d="M50 22 L46 6 L36 17 Z" fill="${c}"/>`;
  else if (E === 'bunny') ears = `<ellipse cx="23" cy="10" rx="5" ry="12" fill="${c}"/><ellipse cx="41" cy="10" rx="5" ry="12" fill="${c}"/>`;
  else if (E === 'bear') ears = `<circle cx="14" cy="16" r="7" fill="${c}"/><circle cx="50" cy="16" r="7" fill="${c}"/>`;
  else if (E === 'sprout') ears = `<path d="M32 12 V5" stroke="#3a3a3a" stroke-width="2"/><ellipse cx="27" cy="5" rx="5" ry="2.4" fill="#5ba87e"/><ellipse cx="37" cy="5" rx="5" ry="2.4" fill="#5ba87e"/>`;
  else if (E === 'antenna') ears = `<path d="M32 12 V3" stroke="#3a3a3a" stroke-width="2"/><circle cx="32" cy="3" r="3" fill="#e9f4a4"/>`;
  let eyes;
  if (expr === 'happy') eyes = '<path d="M17 33 q5 -6 10 0 M37 33 q5 -6 10 0" stroke="#16161a" stroke-width="3" fill="none" stroke-linecap="round"/>';
  else if (expr === 'sad') eyes = '<ellipse cx="22" cy="34" rx="4" ry="4.5" fill="#16161a"/><ellipse cx="42" cy="34" rx="4" ry="4.5" fill="#16161a"/><path d="M16 27 l9 -3 M48 27 l-9 -3" stroke="#16161a" stroke-width="2.5" stroke-linecap="round"/>';
  else eyes = '<ellipse cx="22" cy="33" rx="4.6" ry="5.8" fill="#16161a"/><ellipse cx="42" cy="33" rx="4.6" ry="5.8" fill="#16161a"/><circle cx="23.6" cy="30.8" r="1.8" fill="#fff"/><circle cx="43.6" cy="30.8" r="1.8" fill="#fff"/>';
  const mouth = expr === 'sad' ? '<path d="M28 45 q4 -4 8 0" stroke="#16161a" stroke-width="2.5" fill="none" stroke-linecap="round"/>' : '<path d="M28 42 q2 3 4 0 q2 3 4 0" stroke="#16161a" stroke-width="2.4" fill="none" stroke-linecap="round"/>';
  return `<svg viewBox="0 0 64 64" width="100%" height="100%" aria-hidden="true">${ears}<ellipse cx="32" cy="37" rx="24" ry="22" fill="${c}"/><ellipse cx="14" cy="41" rx="4" ry="2.4" fill="#ff6e8c" opacity=".5"/><ellipse cx="50" cy="41" rx="4" ry="2.4" fill="#ff6e8c" opacity=".5"/>${eyes}${mouth}<ellipse cx="22" cy="58" rx="6" ry="3" fill="rgba(0,0,0,.25)"/><ellipse cx="42" cy="58" rx="6" ry="3" fill="rgba(0,0,0,.25)"/></svg>`;
}

/* ---------------- brain diagram ---------------- */
const NI = 14, NH = 10, NO = 5;
const hid = new Float64Array(NH);
const OUT_GLYPH = ['前', '侧', '冲', '稳', '闪'];
const IN_GROUPS = [{ from: 1, to: 7, col: '#8f9cff', glyph: '看' }, { from: 8, to: 9, col: '#ff8fa3', glyph: '边' }, { from: 10, to: 11, col: '#e9f4a4', glyph: '力' }, { from: 12, to: 13, col: '#96e6b8', glyph: '招' }];
export function drawBrain(cv, genome, think, time, opts) {
  const ctx = cv.getContext('2d'); if (!ctx) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const compact = opts && opts.compact;
  const inp = think && think.inputs, out = think && think.outputs;
  const g = genome;
  if (inp && g) for (let j = 0; j < NH; j++) { let s = 0; for (let i = 0; i < NI; i++) s += g[j * NI + i] * inp[i]; hid[j] = s / (1 + Math.abs(s)); }
  else hid.fill(0);
  const padL = compact ? 10 : 30, padR = compact ? 22 : 34;
  const xI = padL, xH = W * 0.5, xO = W - padR;
  const yI = (i) => 8 + (H - 16) * (i + 0.5) / NI, yH = (j) => 8 + (H - 16) * (j + 0.5) / NH, yO = (o) => 8 + (H - 16) * (o + 0.5) / NO;
  const lime = '233,244,164', blue = '120,140,255';
  ctx.lineCap = 'round';
  // links input -> hidden (skip bias node 0 for clarity)
  for (let j = 0; j < NH; j++) for (let i = 1; i < NI; i++) {
    const w = g ? g[j * NI + i] : 0, a = inp ? inp[i] : 0, sig = w * a;
    const al = Math.min(0.85, Math.abs(sig) * 1.4) + 0.03;
    ctx.strokeStyle = 'rgba(' + (sig >= 0 ? lime : blue) + ',' + al + ')';
    ctx.lineWidth = 0.6 + Math.min(2.2, Math.abs(w) * 1.6);
    ctx.beginPath(); ctx.moveTo(xI, yI(i)); ctx.lineTo(xH, yH(j)); ctx.stroke();
  }
  for (let o = 0; o < NO; o++) for (let j = 0; j < NH; j++) {
    const w = g ? g[NI * NH + o * (NH + 1) + 1 + j] : 0, sig = w * hid[j];
    const al = Math.min(0.9, Math.abs(sig) * 1.4) + 0.04;
    ctx.strokeStyle = 'rgba(' + (sig >= 0 ? lime : blue) + ',' + al + ')';
    ctx.lineWidth = 0.8 + Math.min(2.6, Math.abs(w) * 1.6);
    ctx.beginPath(); ctx.moveTo(xH, yH(j)); ctx.lineTo(xO, yO(o)); ctx.stroke();
    // travelling pulses on strong links
    if (Math.abs(sig) > 0.35) {
      const f = (time * 1.6 + j * 0.17 + o * 0.29) % 1;
      ctx.fillStyle = 'rgba(' + (sig >= 0 ? lime : blue) + ',0.95)';
      ctx.beginPath(); ctx.arc(xH + (xO - xH) * f, yH(j) + (yO(o) - yH(j)) * f, 2.2, 0, 6.283); ctx.fill();
    }
  }
  const node = (x, y, a, r) => {
    ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill();
    ctx.fillStyle = 'rgba(' + (a >= 0 ? lime : blue) + ',' + Math.min(1, Math.abs(a) * 1.1 + 0.08) + ')';
    ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill();
    ctx.strokeStyle = '#3a3a3a'; ctx.lineWidth = 1; ctx.stroke();
  };
  const rI = compact ? 2.6 : Math.max(3, Math.min(6, H / NI / 3)), rH = compact ? 3.4 : Math.max(4, Math.min(8, H / NH / 3)), rO = compact ? 5 : Math.max(6, Math.min(11, H / NO / 3.4));
  for (let i = 1; i < NI; i++) node(xI, yI(i), inp ? Math.max(-1, Math.min(1, inp[i])) : 0, rI);
  for (let j = 0; j < NH; j++) node(xH, yH(j), hid[j], rH);
  for (let o = 0; o < NO; o++) {
    const a = out ? out[o] : 0;
    node(xO, yO(o), a, rO * (1 + (o >= 2 && a > 0.2 ? 0.35 : 0)));
    ctx.fillStyle = o >= 2 && a > 0.2 ? '#e9f4a4' : 'rgba(242,242,242,0.6)';
    ctx.font = '700 ' + (compact ? 9 : 12) + 'px ui-rounded, "PingFang SC", sans-serif'; ctx.textBaseline = 'middle';
    ctx.fillText(OUT_GLYPH[o], xO + rO + 4, yO(o));
  }
  if (!compact) {
    ctx.font = '700 11px ui-rounded, "PingFang SC", sans-serif';
    for (const gr of IN_GROUPS) {
      const y0 = yI(gr.from) - 3, y1 = yI(gr.to) + 3;
      ctx.strokeStyle = gr.col; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(xI - 10, y0); ctx.lineTo(xI - 10, y1); ctx.stroke();
      ctx.fillStyle = gr.col; ctx.textAlign = 'right'; ctx.fillText(gr.glyph, xI - 14, (y0 + y1) / 2); ctx.textAlign = 'left';
    }
  }
}

/* ---------------- fitness chart ---------------- */
export function drawChart(cv, pts, marks) {
  const ctx = cv.getContext('2d'); if (!ctx) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = cv.clientWidth, H = cv.clientHeight; if (!W || !H) return;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = '#262626'; ctx.lineWidth = 1;
  for (let k = 1; k < 4; k++) { const y = H * k / 4; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  if (pts.length < 1) return;
  let lo = Infinity, hi = -Infinity;
  for (const p of pts) { lo = Math.min(lo, p); hi = Math.max(hi, p); }
  if (hi - lo < 10) { hi = lo + 10; }
  const n = Math.max(pts.length, 12);
  const X = (i) => 6 + (W - 14) * i / (n - 1), Y = (v) => H - 8 - (H - 18) * (v - lo) / (hi - lo);
  const grd = ctx.createLinearGradient(0, 0, 0, H); grd.addColorStop(0, 'rgba(233,244,164,0.28)'); grd.addColorStop(1, 'rgba(233,244,164,0)');
  ctx.beginPath(); ctx.moveTo(X(0), H);
  pts.forEach((p, i) => ctx.lineTo(X(i), Y(p)));
  ctx.lineTo(X(pts.length - 1), H); ctx.closePath(); ctx.fillStyle = grd; ctx.fill();
  ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(X(i), Y(p)) : ctx.moveTo(X(i), Y(p))));
  ctx.strokeStyle = '#e9f4a4'; ctx.lineWidth = 3; ctx.lineJoin = 'round'; ctx.stroke();
  for (const m of marks) { if (m >= pts.length) continue; ctx.fillStyle = '#e9f4a4'; star(ctx, X(m), Y(pts[m]) - 10, 7); }
  const last = pts.length - 1; ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(X(last), Y(pts[last]), 4.5, 0, 6.283); ctx.fill();
}
function star(ctx, x, y, r) { ctx.beginPath(); for (let i = 0; i < 10; i++) { const rr = i % 2 ? r * 0.45 : r, a = i / 10 * 6.283 - Math.PI / 2; ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); } ctx.closePath(); ctx.fill(); }

/* ---------------- UI ---------------- */
export function createUI(root, H) {
  const sfx = (n) => { try { H.sfx && H.sfx(n); } catch (e) { /* ignore */ } };
  root.classList.add('ui-root');
  const reduced = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };

  /* ---- persistent bits ---- */
  const muteBtn = h('button', 'ui-mute', { type: 'button', 'aria-label': '声音' }, [ico('sound')]);
  muteBtn.addEventListener('click', () => { const m = H.onMute(); muteBtn.innerHTML = ''; muteBtn.appendChild(ico(m ? 'mute' : 'sound')); });
  const toastEl = h('div', 'ui-toast', { role: 'status', 'aria-live': 'polite' });
  root.appendChild(muteBtn); root.appendChild(toastEl);

  /* ---- hatch ---- */
  const hatchHint = h('div', 'ui-hatch', null, [h('div', 'ui-hatch-finger', null, [ico('tap')]), h('div', 'ui-hatch-l', { text: '点一点' })]);
  root.appendChild(hatchHint);

  /* ---- home ---- */
  const lvNum = h('span', 'ui-lv-num', { text: '0' });
  const meter = h('span', 'ui-meter');
  const nameEl = h('span', 'ui-name');
  const badge = h('button', 'ui-badge', { type: 'button', 'aria-label': '智力' }, [h('span', 'ui-lv', null, [ico('brain', 'ui-lv-ico'), h('span', 'ui-lv-k', { text: 'Lv' }), lvNum]), h('span', 'ui-badge-r', null, [nameEl, meter])]);
  const quoteEl = h('button', 'ui-quote', { type: 'button', 'aria-label': '口令' });
  quoteEl.addEventListener('click', () => H.onOpenBrain && H.onOpenBrain());
  const autoBtn = h('button', 'ui-auto', { type: 'button', 'aria-label': '自动托管' }, [ico('robot', 'ui-auto-ico'), h('span', null, { text: '托管' })]);
  autoBtn.addEventListener('click', () => H.onAgent && H.onAgent());
  badge.addEventListener('click', () => H.onOpenBrain && H.onOpenBrain());
  const styleChip = h('button', 'ui-style-chip', { type: 'button', 'aria-label': '性格' });
  styleChip.addEventListener('click', () => H.onOpenBrain && H.onOpenBrain());
  const skillRow = h('div', 'ui-skill-row');
  const trainBtn = h('button', 'ui-big ui-big-train', { type: 'button' }, [ico('dumbbell', 'ui-big-ico'), h('span', 'ui-big-l', { text: '训练' }), h('span', 'ui-cost', null, [ico('bolt'), h('span', null, { text: '1' })])]);
  const arenaBtn = h('button', 'ui-big ui-big-arena', { type: 'button' }, [ico('trophy', 'ui-big-ico'), h('span', 'ui-big-l', { text: '擂台' })]);
  const tryBtn = h('button', 'ui-try', { type: 'button', 'aria-label': '我来试试' }, [ico('joy', 'ui-try-ico'), h('span', null, { text: '我来试试' })]);
  trainBtn.addEventListener('click', () => H.onTrain());
  arenaBtn.addEventListener('click', () => H.onArena());
  tryBtn.addEventListener('click', () => H.onTry());
  const home = h('div', 'ui-home', null, [
    h('div', 'ui-home-top', null, [badge, quoteEl]),
    h('div', 'ui-home-bottom', null, [h('div', 'ui-home-row', null, [styleChip, skillRow, autoBtn, tryBtn]), h('div', 'ui-bigs', null, [trainBtn, arenaBtn])]),
  ]);
  root.appendChild(home);

  /* ---- sheets ---- */
  let sheetEl = null;
  function openSheet(cls, title, build) {
    closeSheet(true);
    const x = h('button', 'ui-sheet-x', { type: 'button', 'aria-label': '关闭' }, [ico('close')]);
    x.addEventListener('click', () => { closeSheet(); H.onSheetClose && H.onSheetClose(); });
    const body = h('div', 'ui-sheet-body');
    const card = h('div', 'ui-sheet ' + cls, { role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, [h('div', 'ui-sheet-head', null, [h('h2', 'ui-sheet-title', { text: title }), x]), body]);
    const scrim = h('div', 'ui-scrim', null, [card]);
    scrim.addEventListener('click', (e) => { if (e.target === scrim) { closeSheet(); H.onSheetClose && H.onSheetClose(); } });
    root.appendChild(scrim); sheetEl = scrim;
    build(body);
    sfx('uiSelect');
    return body;
  }
  function closeSheet(silent) { if (sheetEl) { sheetEl.remove(); sheetEl = null; if (!silent) sfx('uiMove'); } }

  function brainSheet(d) {
    openSheet('ui-sheet-brain', '性格和技能', (body) => {
      if (d.canPrompt) {
        const field = h('input', 'ui-say-in', { type: 'text', maxlength: '60', placeholder: '对它说一句话…', 'aria-label': '口令', enterkeyhint: 'send' });
        if (d.promptText && !d.promptPreset) field.value = d.promptText;
        const send = h('button', 'ui-say-go', { type: 'submit', 'aria-label': '说' }, [ico('send')]);
        const form = h('form', 'ui-say', null, [ico('chat', 'ui-say-ico'), field, send]);
        const chips = h('div', 'ui-say-ex');
        (d.examples || []).slice(0, 6).forEach((ex) => {
          const c = h('button', 'ui-say-chip', { type: 'button', text: ex });
          c.addEventListener('click', () => { field.value = ex; submit(); });
          chips.appendChild(c);
        });
        const submit = () => {
          const t = field.value.trim(); if (!t) { field.focus(); return; }
          try { field.blur(); } catch (e) { /* ignore */ }
          const r = H.onPrompt(t);
          if (r && r.ok) closeSheet(true);
          else { chips.classList.remove('is-pulse'); void chips.offsetWidth; chips.classList.add('is-pulse'); sfx('nope'); }
        };
        form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
        body.appendChild(form); body.appendChild(chips);
        body.appendChild(h('p', 'ui-say-note', { text: '演示里口令由关键词理解，不接大模型。' }));
        body.appendChild(h('p', 'ui-sheet-k', null, [ico('cheer'), h('span', null, { text: '一键选' })]));
      }
      const styles = h('div', 'ui-styles', { role: 'radiogroup', 'aria-label': '性格' });
      d.styles.forEach((s) => {
        const on = s.id === d.style && (!d.canPrompt || d.promptPreset === s.id);
        const b = h('button', 'ui-style ui-style-' + s.id + (on ? ' is-on' : ''), { type: 'button', role: 'radio', 'aria-checked': String(on) }, [
          ico(s.id, 'ui-style-ico'), h('span', 'ui-style-name', { text: s.name }), h('span', 'ui-style-q', { text: '“' + s.prompt + '”' })]);
        b.addEventListener('click', () => { if (on) return; d.style = s.id; d.promptPreset = s.id; H.onStyle(s.id); brainSheet(d); });
        styles.appendChild(b);
      });
      if (!d.canPrompt) body.appendChild(h('p', 'ui-sheet-k', null, [ico('brain'), h('span', null, { text: '给它一句话' })]));
      body.appendChild(styles);
      body.appendChild(h('p', 'ui-sheet-k', null, [ico('cheer'), h('span', null, { text: '技能卡' })]));
      const sk = h('div', 'ui-skills');
      d.skills.forEach((s) => {
        const on = s.learned;
        sk.appendChild(h('div', 'ui-skill' + (on ? ' is-on' : ' is-locked'), { 'aria-label': s.name + (on ? '' : '，Lv' + s.unlock + ' 解锁') }, [
          ico(s.id, 'ui-skill-ico'), h('span', 'ui-skill-name', { text: s.name }),
          on ? ico('check', 'ui-skill-mark') : h('span', 'ui-skill-lock', null, [ico('lock'), h('span', null, { text: 'Lv' + s.unlock })]),
        ]));
      });
      body.appendChild(sk);
    });
  }

  function rivalCard(r, onPick) {
    const c = h('button', 'ui-rcard is-' + r.state, { type: 'button', 'aria-label': r.name + ' Lv' + r.level }, [
      h('span', 'ui-rcard-face', { html: portrait(r.look, r.css, r.state === 'beaten' ? 'happy' : 'idle') }),
      h('span', 'ui-rcard-name', { text: r.name }),
      h('span', 'ui-rcard-lv', null, [ico('brain'), h('span', null, { text: 'Lv ' + r.level })]),
      r.state === 'beaten' ? h('span', 'ui-rcard-tag is-ok', null, [ico('check')]) : r.state === 'locked' ? h('span', 'ui-rcard-tag', null, [ico('lock')]) : null,
      r.prize ? h('span', 'ui-rcard-prize', null, [ico('coin'), h('span', null, { text: '+' + r.prize })]) : null,
    ]);
    if (r.state === 'locked') c.setAttribute('aria-disabled', 'true');
    c.addEventListener('click', () => { if (r.state === 'locked') { sfx('nope'); c.classList.remove('is-shake'); void c.offsetWidth; c.classList.add('is-shake'); return; } closeSheet(true); onPick(r); });
    return c;
  }
  function ladderSheet(list, title, onPick) {
    openSheet('ui-sheet-ladder', title, (body) => {
      const row = h('div', 'ui-rivals');
      list.forEach((r) => row.appendChild(rivalCard(r, onPick)));
      body.appendChild(row);
      const next = row.querySelector('.is-next');
      if (next) setTimeout(() => { try { next.scrollIntoView({ inline: 'center', block: 'nearest' }); } catch (e) { /* ignore */ } }, 30);
    });
  }

  /* ---- training HUD ---- */
  const genNum = h('span', 'ui-gen-num', { text: '0' });
  const trLv = h('span', 'ui-trlv-num', { text: '0' });
  const chartCv = h('canvas', 'ui-chart');
  const brainCv = h('canvas', 'ui-brain');
  const stopBtn = h('button', 'ui-stop', { type: 'button', 'aria-label': '结束' }, [ico('stop'), h('span', null, { text: '结束' })]);
  stopBtn.addEventListener('click', () => H.onStopTrain());
  const vsBot = h('span', 'ui-train-vs');
  const train = h('div', 'ui-train', null, [
    h('div', 'ui-train-top', null, [
      h('div', 'ui-gen', null, [h('span', 'ui-gen-k', { text: '第' }), genNum, h('span', 'ui-gen-k', { text: '代' })]),
      h('div', 'ui-trlv', null, [ico('brain'), h('span', null, { text: 'Lv' }), trLv]),
      h('div', 'ui-ff', null, [ico('ff'), h('span', null, { text: '×3' })]),
    ]),
    vsBot,
    h('div', 'ui-train-panel', null, [
      h('div', 'ui-panel-cell ui-cell-chart', null, [h('div', 'ui-cell-k', null, [ico('trophy'), h('span', null, { text: '越来越强' })]), chartCv]),
      h('div', 'ui-panel-cell ui-cell-brain', null, [h('div', 'ui-cell-k', null, [ico('brain'), h('span', null, { text: '它在想' })]), brainCv]),
    ]),
    stopBtn,
  ]);
  root.appendChild(train);
  let chartPts = [], chartMarks = [];

  /* ---- match HUD ---- */
  const plates = [0, 1].map((i) => {
    const face = h('span', 'ui-plate-face');
    const name = h('span', 'ui-plate-name');
    const lv = h('span', 'ui-plate-lv');
    const st = h('span', 'ui-stam-fill');
    const el = h('div', 'ui-plate ui-plate-' + i, null, [face, h('span', 'ui-plate-mid', null, [h('span', 'ui-plate-row', null, [name, lv]), h('span', 'ui-stam', null, [st])])]);
    return { el, face, name, lv, st };
  });
  const clock = h('div', 'ui-clock', null, [h('span', 'ui-clock-n', { text: '30' })]);
  const miniBrain = h('canvas', 'ui-minibrain');
  const miniWrap = h('div', 'ui-miniwrap', null, [h('div', 'ui-cell-k', null, [ico('brain'), h('span', null, { text: '它在想' })]), miniBrain]);
  const bubbles = [0, 1].map((i) => {
    const icon = h('span', 'ui-bub-ico');
    const arrow = h('span', 'ui-bub-arrow', { html: '<svg viewBox="0 0 24 24" width="100%" height="100%"><path d="M4 12h12M12 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>' });
    const el = h('div', 'ui-bub ui-bub-' + i, null, [icon, arrow, h('span', 'ui-bub-tail')]);
    return { el, icon, arrow, mood: '', shown: false };
  });
  const matchEl = h('div', 'ui-match', null, [h('div', 'ui-plates', null, [plates[0].el, clock, plates[1].el]), miniWrap, bubbles[0].el, bubbles[1].el]);
  root.appendChild(matchEl);
  matchEl.addEventListener('pointerdown', (e) => { if (e.target === matchEl && H.onCheer) H.onCheer(e.clientX, e.clientY); });

  /* ---- human controls ---- */
  const joyKnob = h('span', 'ui-joy-knob');
  const joy = h('div', 'ui-joy', null, [h('span', 'ui-joy-base'), joyKnob]);
  const actBtns = [['dash', 1, '冲'], ['brace', 2, '稳'], ['feint', 4, '闪']].map(([id, bit, l]) => {
    const b = h('button', 'ui-act ui-act-' + id, { type: 'button', 'aria-label': l }, [ico(id, 'ui-act-ico'), h('span', 'ui-act-l', { text: l })]);
    b.dataset.bit = bit; return b;
  });
  const controls = h('div', 'ui-controls', null, [joy, h('div', 'ui-acts', null, actBtns)]);
  root.appendChild(controls);
  const input = { ax: 0, ay: 0, btn: 0, kx: 0, ky: 0, kb: 0, jx: 0, jy: 0, tb: 0 };
  let joyId = null, joyOx = 0, joyOy = 0;
  const JR = 56;
  joy.addEventListener('pointerdown', (e) => { joyId = e.pointerId; joy.setPointerCapture(e.pointerId); const r = joy.getBoundingClientRect(); joyOx = r.left + r.width / 2; joyOy = r.top + r.height / 2; moveJoy(e); e.preventDefault(); });
  joy.addEventListener('pointermove', (e) => { if (e.pointerId === joyId) moveJoy(e); });
  const endJoy = (e) => { if (e.pointerId !== joyId) return; joyId = null; input.jx = input.jy = 0; joyKnob.style.transform = ''; };
  joy.addEventListener('pointerup', endJoy); joy.addEventListener('pointercancel', endJoy);
  function moveJoy(e) {
    let dx = e.clientX - joyOx, dy = e.clientY - joyOy; const l = Math.hypot(dx, dy);
    if (l > JR) { dx = dx / l * JR; dy = dy / l * JR; }
    input.jx = dx / JR; input.jy = dy / JR;
    joyKnob.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
  }
  actBtns.forEach((b) => {
    const bit = +b.dataset.bit;
    b.addEventListener('pointerdown', (e) => { input.tb |= bit; b.classList.add('is-down'); e.preventDefault(); });
    const up = () => { input.tb &= ~bit; b.classList.remove('is-down'); };
    b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('pointerleave', up);
  });
  const keys = new Set();
  window.addEventListener('keydown', (e) => { if (root.dataset.mode !== 'match' || !controls.classList.contains('is-on')) return; keys.add(e.code); if (/Arrow|Space/.test(e.code)) e.preventDefault(); });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => keys.clear());

  /* ---- agent (autopilot) pill: visible in every mode while the agent runs ---- */
  const agentText = h('span', 'ui-agent-t');
  const agentStop = h('button', 'ui-agent-stop', { type: 'button', 'aria-label': '停止托管' }, [ico('stop')]);
  agentStop.addEventListener('click', () => H.onAgentStop && H.onAgentStop());
  const agentPill = h('div', 'ui-agent', { role: 'status', 'aria-live': 'polite' }, [h('span', 'ui-agent-ico', null, [ico('robot')]), agentText, agentStop]);
  root.appendChild(agentPill);
  /* ---- flying 'understood' chips + question mark over the pet ---- */
  const flyLayer = h('div', 'ui-fly');
  root.appendChild(flyLayer);

  /* ---- overlays ---- */
  const overlay = h('div', 'ui-overlay');
  root.appendChild(overlay);
  function showOverlay(el, ms) {
    return new Promise((resolve) => {
      overlay.textContent = ''; overlay.appendChild(el); overlay.classList.add('is-on');
      let done = false; const t = setTimeout(fin, reduced() ? Math.min(ms, 1200) : ms);
      function fin() { if (done) return; done = true; clearTimeout(t); overlay.classList.remove('is-on'); setTimeout(() => { if (overlay.firstChild === el) overlay.textContent = ''; }, 250); resolve(); }
      el.addEventListener('click', () => { if (!el.dataset.noskip) fin(); });
    });
  }

  /* ---- guide (first-time pulse) ---- */
  function guide(step) {
    trainBtn.classList.toggle('is-guide', step === 1);
    arenaBtn.classList.toggle('is-guide', step === 2);
  }

  let toastT = 0;
  const api = {
    setMode(m) {
      root.dataset.mode = m;
      if (m !== 'match') { controls.classList.remove('is-on'); bubbles.forEach((b) => { b.el.classList.remove('is-on'); b.shown = false; }); }
      if (m !== 'home') closeSheet(true);
    },
    toast(text, kind) {
      toastEl.textContent = text; toastEl.className = 'ui-toast is-on' + (kind ? ' is-' + kind : '');
      clearTimeout(toastT); toastT = setTimeout(() => { toastEl.className = 'ui-toast'; }, 1800);
    },
    setMuted(m) { muteBtn.innerHTML = ''; muteBtn.appendChild(ico(m ? 'mute' : 'sound')); },
    setHome(d) {
      lvNum.textContent = String(d.level); nameEl.textContent = d.name;
      meter.textContent = '';
      for (let i = 0; i < d.maxLevel; i++) meter.appendChild(h('i', i < d.level ? 'is-on' : ''));
      const st = d.styles.find((s) => s.id === d.style) || d.styles[0];
      styleChip.textContent = ''; styleChip.className = 'ui-style-chip is-' + st.id;
      styleChip.appendChild(ico(st.id, 'ui-style-chip-ico')); styleChip.appendChild(h('span', null, { text: st.name }));
      skillRow.textContent = '';
      d.skills.forEach((s) => {
        const b = h('button', 'ui-mini-skill' + (s.learned ? ' is-on' : ' is-locked'), { type: 'button', 'aria-label': s.name }, [ico(s.id), s.learned ? null : h('span', 'ui-mini-lock', null, [ico('lock')])]);
        b.addEventListener('click', () => H.onOpenBrain && H.onOpenBrain());
        skillRow.appendChild(b);
      });
      trainBtn.classList.toggle('is-empty', d.energy <= 0);
      quoteEl.textContent = d.quote ? '“' + d.quote + '”' : '';
      quoteEl.style.display = d.quote ? '' : 'none';
      guide(d.guide);
    },
    bumpLevel() { badge.classList.remove('is-pop'); void badge.offsetWidth; badge.classList.add('is-pop'); },
    brainSheet, closeSheet,
    ladder(list, onPick) { ladderSheet(list, '擂台', onPick); },
    tryPick(list, onPick) { ladderSheet(list, '我来试试', onPick); },
    hatchHint(on) { hatchHint.classList.toggle('is-on', !!on); },

    trainStart(d) { chartPts = []; chartMarks = []; genNum.textContent = '0'; trLv.textContent = String(d.level); vsBot.innerHTML = ''; vsBot.appendChild(h('span', 'ui-vs-face', { html: portrait(d.botLook, d.botCss) })); vsBot.appendChild(h('span', null, { text: d.botName })); drawChart(chartCv, chartPts, chartMarks); },
    trainBot(d) { vsBot.innerHTML = ''; vsBot.appendChild(h('span', 'ui-vs-face', { html: portrait(d.botLook, d.botCss) })); vsBot.appendChild(h('span', null, { text: d.botName })); },
    trainUpdate(d) {
      genNum.textContent = String(d.gen);
      genNum.classList.remove('is-tick'); void genNum.offsetWidth; genNum.classList.add('is-tick');
      chartPts.push(d.fitness); if (d.levelUp) chartMarks.push(chartPts.length - 1);
      trLv.textContent = String(d.level);
      drawChart(chartCv, chartPts, chartMarks);
    },
    drawTrainBrain(genome, think, t) { drawBrain(brainCv, genome, think, t); },
    drawMiniBrain(genome, think, t) { drawBrain(miniBrain, genome, think, t, { compact: true }); },

    matchStart(d) {
      [d.left, d.right].forEach((p, i) => {
        plates[i].face.innerHTML = portrait(p.look, p.css);
        plates[i].name.textContent = p.name; plates[i].lv.textContent = p.level != null ? 'Lv ' + p.level : '';
        plates[i].el.classList.toggle('is-human', !!p.human);
      });
      miniWrap.classList.toggle('is-on', !!d.brain);
      controls.classList.toggle('is-on', !!d.human);
      clock.classList.remove('is-low');
    },
    matchUpdate(d) {
      plates[0].st.style.transform = 'scaleX(' + d.s0.toFixed(3) + ')';
      plates[1].st.style.transform = 'scaleX(' + d.s1.toFixed(3) + ')';
      const sec = Math.ceil(d.left);
      if (clock.firstChild.textContent !== String(sec)) { clock.firstChild.textContent = String(sec); clock.classList.toggle('is-low', sec <= 5); }
    },
    bubble(i, show, x, y, mood, ang, len) {
      const b = bubbles[i];
      if (!show) { if (b.shown) { b.el.classList.remove('is-on'); b.shown = false; } return; }
      if (!b.shown) { b.el.classList.add('is-on'); b.shown = true; }
      b.el.style.transform = 'translate3d(' + (x | 0) + 'px,' + (y | 0) + 'px,0)';
      if (mood !== b.mood) {
        b.mood = mood; b.icon.innerHTML = UI_IC[mood] || UI_IC.center; b.el.style.setProperty('--mc', MOOD_COL[mood] || '#f2f2f2');
        b.el.classList.remove('is-pop'); void b.el.offsetWidth; b.el.classList.add('is-pop');
      }
      b.arrow.style.transform = 'rotate(' + ang.toFixed(2) + 'rad) scale(' + (0.55 + Math.min(1, len) * 0.45).toFixed(2) + ')';
      b.arrow.style.opacity = len > 0.15 ? '1' : '0.2';
    },
    getInput() {
      let kx = 0, ky = 0, kb = 0;
      if (keys.has('KeyA') || keys.has('ArrowLeft')) kx -= 1;
      if (keys.has('KeyD') || keys.has('ArrowRight')) kx += 1;
      if (keys.has('KeyW') || keys.has('ArrowUp')) ky -= 1;
      if (keys.has('KeyS') || keys.has('ArrowDown')) ky += 1;
      if (keys.has('Space')) kb |= 1;
      if (keys.has('ShiftLeft') || keys.has('ShiftRight') || keys.has('KeyJ')) kb |= 2;
      if (keys.has('KeyK') || keys.has('KeyE')) kb |= 4;
      const l = Math.hypot(kx, ky); if (l > 1) { kx /= l; ky /= l; }
      input.ax = Math.abs(input.jx) + Math.abs(input.jy) > 0 ? input.jx : kx;
      input.ay = Math.abs(input.jx) + Math.abs(input.jy) > 0 ? input.jy : ky;
      input.btn = kb | input.tb;
      return input;
    },

    versus(L, R) {
      const el = h('div', 'ui-vs', { 'data-noskip': '1' }, [
        h('div', 'ui-vs-side ui-vs-l', null, [h('span', 'ui-vs-big', { html: portrait(L.look, L.css) }), h('span', 'ui-vs-name', { text: L.name }), h('span', 'ui-vs-lv', { text: L.level != null ? 'Lv ' + L.level : '' })]),
        h('div', 'ui-vs-mid', { text: 'VS' }),
        h('div', 'ui-vs-side ui-vs-r', null, [h('span', 'ui-vs-big', { html: portrait(R.look, R.css) }), h('span', 'ui-vs-name', { text: R.name }), h('span', 'ui-vs-lv', { text: R.level != null ? 'Lv ' + R.level : '' })]),
      ]);
      el.dataset.noskip = '1';
      return showOverlay(el, 1900);
    },
    countdown() {
      const el = h('div', 'ui-go', { 'data-noskip': '1' }, [h('span', null, { text: '开始' })]);
      el.dataset.noskip = '1';
      return showOverlay(el, 700);
    },
    result(win, sub) {
      const el = h('div', 'ui-result ' + (win ? 'is-win' : 'is-lose'), null, [h('div', 'ui-result-big', { text: win ? '赢了' : '输了' }), sub ? h('div', 'ui-result-sub', { text: sub }) : null]);
      return showOverlay(el, 1600);
    },
    levelUp(level, skill) {
      const kids = [h('div', 'ui-lvup-rays'), h('div', 'ui-lvup-k', null, [ico('brain'), h('span', null, { text: '变聪明了' })]), h('div', 'ui-lvup-n', null, [h('span', 'ui-lvup-lv', { text: 'Lv' }), h('span', null, { text: String(level) })])];
      if (skill) kids.push(h('div', 'ui-lvup-skill', null, [ico(skill.id, 'ui-lvup-skill-ico'), h('span', null, { text: '学会 ' + skill.name })]));
      const el = h('div', 'ui-lvup', null, kids);
      return showOverlay(el, skill ? 3000 : 2300);
    },
    agent(on, text) { root.dataset.agent = on ? 'on' : ''; agentPill.classList.toggle('is-on', !!on); autoBtn.classList.toggle('is-on', !!on); if (text != null) { agentText.textContent = text; agentPill.classList.remove('is-new'); void agentPill.offsetWidth; agentPill.classList.add('is-new'); } },
    agentSheet(d, onStart) {
      openSheet('ui-sheet-agent', '自动托管', (body) => {
        body.appendChild(h('p', 'ui-agent-lede', null, [ico('robot', 'ui-agent-big'), h('span', null, { text: '它自己训练、上擂台、领奖励，每一步都记在链上（演示里是模拟账本）。' })]));
        let spend = !!d.allowSpend, cap = d.cap || 4;
        const sw = h('button', 'ui-switch' + (spend ? ' is-on' : ''), { type: 'button', role: 'switch', 'aria-checked': String(spend) }, [h('span', 'ui-switch-k'), h('span', 'ui-switch-l', null, [ico('coin'), h('span', null, { text: '允许花 pbUSD' })])]);
        const caps = h('div', 'ui-caps' + (spend ? '' : ' is-off'));
        [2, 4, 8].forEach((c) => {
          const b = h('button', 'ui-cap' + (c === cap ? ' is-on' : ''), { type: 'button' }, [h('span', null, { text: '≤ ' + c })]);
          b.addEventListener('click', () => { cap = c; caps.querySelectorAll('.ui-cap').forEach((x) => x.classList.toggle('is-on', x === b)); sfx('uiMove'); });
          caps.appendChild(b);
        });
        sw.addEventListener('click', () => { spend = !spend; sw.classList.toggle('is-on', spend); sw.setAttribute('aria-checked', String(spend)); caps.classList.toggle('is-off', !spend); sfx('uiMove'); });
        body.appendChild(sw); body.appendChild(caps);
        body.appendChild(h('p', 'ui-say-note', { text: '最多 ' + d.max + ' 步，随时一键停。它只会花你允许的额度买能量，从不充值或提现。' }));
        const go = h('button', 'ui-agent-go', { type: 'button' }, [ico('robot'), h('span', null, { text: '开始托管' })]);
        go.addEventListener('click', () => { closeSheet(true); onStart({ allowSpend: spend, cap }); });
        body.appendChild(go);
      });
    },
    agentSummary(d) {
      const cell = (ic, n, l) => h('div', 'ui-sum-cell', null, [ico(ic), h('span', 'ui-sum-n', { text: String(n) }), h('span', 'ui-sum-l', { text: l })]);
      const el = h('div', 'ui-sum', null, [
        h('div', 'ui-sum-head', null, [ico('robot'), h('span', null, { text: '托管结束' })]),
        h('div', 'ui-sum-grid', null, [cell('trophy', d.matches, '对战'), cell('check', d.wins, '赢了'), cell('coin', '+' + d.earned, '赚到'), cell('bolt', '-' + d.spent, '花掉')]),
        h('div', 'ui-sum-sub', { text: d.steps + ' 步' }),
      ]);
      return showOverlay(el, 4200);
    },
    flyChips(effects, x, y) {
      const n = effects.length;
      effects.forEach((t, k) => {
        const c = h('span', 'ui-flychip', { text: t });
        c.style.left = '50%'; c.style.top = '78%';
        flyLayer.appendChild(c);
        const tx = x + (k - (n - 1) / 2) * 0, ty = y - 40 - k * 40;
        setTimeout(() => { c.style.transform = 'translate(-50%,-50%)'; c.style.left = tx + 'px'; c.style.top = ty + 'px'; c.classList.add('is-in'); }, 60 + k * 220);
        setTimeout(() => c.classList.add('is-out'), 2600 + k * 220);
        setTimeout(() => c.remove(), 3200 + k * 220);
      });
    },
    question(x, y) {
      const q = h('span', 'ui-q', { text: '?' }); q.style.left = x + 'px'; q.style.top = (y - 30) + 'px';
      flyLayer.appendChild(q); setTimeout(() => q.remove(), 1800);
    },
    trainDone(d) {
      const el = h('div', 'ui-tdone', null, [
        h('div', 'ui-tdone-row', null, [ico('brain', 'ui-tdone-ico'), h('span', 'ui-tdone-n', { text: 'Lv ' + d.level }), d.up ? h('span', 'ui-tdone-up', { text: '+' + d.up }) : null]),
        h('div', 'ui-tdone-sub', { text: d.gens + ' 代' }),
      ]);
      return showOverlay(el, 1500);
    },
  };
  return api;
}
