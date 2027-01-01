// Tiny DOM helper. Text always becomes a text node; there is no way to pass HTML.
import { contractAt } from '../lib/contracts.js';
import { shortAddress, shortHash } from '../lib/units.js';

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'open') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (c instanceof Node ? c : document.createTextNode(String(c)))));
  return el;
}
export const button = (label, onclick, props = {}) => h('button', { type: 'button', onclick, ...props }, label);

async function copy(text, el) {
  let ok = true;
  try { await navigator.clipboard.writeText(text); } catch { ok = false; }
  el.textContent = ok ? '已复制' : '复制失败';
  setTimeout(() => { el.textContent = '复制'; }, 1400);
}
const copyable = (full, short, what) => {
  let open = false;
  const text = button(short, () => { open = !open; text.textContent = open ? full : short; text.setAttribute('aria-expanded', String(open)); },
    { class: 'hex', title: full, 'aria-label': `${what} ${full}，点按切换完整显示`, 'aria-expanded': 'false' });
  return h('span', { class: 'copyable' }, text, button('复制', (e) => copy(full, e.currentTarget), { class: 'copy', 'aria-label': `复制${what} ${short}` }));
};
export function addr(address, addresses, { full = false } = {}) {
  const name = addresses && contractAt(addresses, address);
  return h('span', { class: 'addr' }, name && h('span', { class: 'addr-name' }, name), full
    ? h('span', { class: 'copyable' }, h('span', { class: 'hex full' }, address), button('复制', (e) => copy(address, e.currentTarget), { class: 'copy', 'aria-label': '复制地址' }))
    : copyable(address, shortAddress(address), '地址'));
}
export const hash = (value, what = '交易哈希') => copyable(value, shortHash(value), what);

/** columns: [label, { num }]; rows: arrays of cells. Becomes stacked rows on a phone. */
export function table(columns, rows, { empty, caption } = {}) {
  if (!rows.length) return h('p', { class: 'empty' }, empty ?? '没有记录。');
  return h('table', { class: 'table' }, caption && h('caption', {}, caption),
    h('thead', {}, h('tr', {}, columns.map(([label, o]) => h('th', { scope: 'col', class: o?.num ? 'num' : o?.act ? 'act' : null }, label)))),
    h('tbody', {}, rows.map((cells) => h('tr', {}, cells.map((c, i) => h('td', { 'data-label': columns[i][0], class: [columns[i][1]?.num && 'num', columns[i][1]?.act && 'act'].filter(Boolean).join(' ') || null }, Array.isArray(c) ? h('span', {}, c) : c))))));
}
export const section = (title, note, ...body) => h('section', { class: 'block' }, h('div', { class: 'block-head' }, h('h2', {}, title), note && h('p', { class: 'note' }, note)), ...body);
export const lamp = (kind, label) => h('span', { class: `lamp ${kind}` }, label);
/** Share of a whole, 0..1. Width is set through CSSOM, which the CSP allows. */
export function gauge(share, label, kind = '') {
  const fill = h('i');
  fill.style.width = `${Math.min(100, Math.max(0, share * 100))}%`;
  return h('span', { class: `gauge ${kind}`, role: 'img', 'aria-label': label }, fill);
}
