// Start-up, login, refresh loop and the frame around the pages.
import { CHAIN_NAMES, checkIntegrity, createChain, loadConsts, loadRoles, loadState } from '../lib/chain.js';
import { parseDeployment } from '../lib/contracts.js';
import { deriveAll } from '../lib/derive.js';
import { explain } from '../lib/errors.js';
import { createLogBook } from '../lib/logs.js';
import { isOpen } from '../lib/queue.js';
import { ROLE_INFO, roleKey } from '../lib/types.js';
import { formatDecimal, formatSpan } from '../lib/units.js';
import { connect, discoverWallets, switchChain, walletAccount, walletChainId } from '../lib/wallet.js';
import { createDialog } from './dialog.js';
import { addr, button, h, hash } from './dom.js';
import { NAV, PAGES } from './views.js';

const LOCAL = ['127.0.0.1', 'localhost'].includes(location.hostname);
const root = document.getElementById('app');
const emptySession = () => ({ provider: null, name: null, account: null, chainId: null, roles: new Map() });

let epoch = 0; // grows whenever the account or chain changes; older answers are thrown away
let fetchedAt = Date.now();
let wallets = [];
const app = {
  deployment: null, chain: null, consts: null, state: null, integrity: null, derived: null, logs: null, logsError: null, scan: 0,
  session: emptySession(), readOnly: false, ui: {}, tx: null, times: new Map(), error: null, fatal: null,
  epoch: () => epoch,
  now: () => app.state.head.timestamp + BigInt(Math.floor((Date.now() - fetchedAt) / 1000)),
  /** Why no write may be sent right now, or null. */
  writesBlocked() {
    const { account, chainId } = app.session;
    if (!account) return '先连接钱包。';
    if (!app.integrity?.ok) return '合约地址或权限没有通过核对，写操作已停用。';
    if (chainId !== app.deployment.chainId) return `钱包不在${CHAIN_NAMES[app.deployment.chainId]}（${app.deployment.chainId}）。`;
    return null;
  },
  setTx(tx) { app.tx = tx; render(); },
  refresh, render, wantTimes,
};
app.dialog = createDialog(app);

// ---- deployment ----
async function loadDeployment() {
  // Only files shipped with the page. A local chain is only ever considered when the page itself is local.
  for (const id of LOCAL ? [945, 31337] : [945]) {
    const res = await fetch(`./addresses.${id}.json`, { cache: 'no-cache', credentials: 'omit' }).catch(() => null);
    if (res?.ok) return parseDeployment(await res.json(), id);
  }
  throw new Error('页面没有附带部署文件 addresses.945.json。请先用 npm run addresses 生成。');
}

// ---- refresh ----
let busy = null;
let slow = 0;
let book = null;
function refresh() { busy ??= load().finally(() => { busy = null; }); return busy; }
async function load() {
  try {
    if (!app.consts || !app.integrity?.ok || slow++ % 5 === 0) {
      app.integrity = await checkIntegrity(app.chain);
      if (!app.integrity.ok && !app.consts && app.integrity.problems.some((p) => /没有合约代码|RPC 连到/.test(p))) { app.fatal = app.integrity.problems; return render(); }
      app.fatal = null;
      app.consts ??= await loadConsts(app.chain);
    }
    const state = await loadState(app.chain, app.consts);
    state.validators = app.derived?.validators ?? null;
    app.state = state;
    fetchedAt = Date.now();
    await refreshRoles();
    app.error = null;
    render();
  } catch (e) { app.error = explain(e).text; return render(); }
  try {
    app.logs = await book.upTo(app.state.head.number);
    app.derived = await deriveAll(app.chain, app.logs, app.state);
    app.state.validators = app.derived.validators;
    app.logsError = null;
  } catch (e) { app.logsError = explain(e).text; }
  render();
}
async function refreshRoles() {
  const mine = epoch;
  const { account } = app.session;
  if (!account) return;
  const roles = await loadRoles(app.chain.read, account, app.state.head.timestamp);
  if (mine === epoch) app.session.roles = roles;
}
let timesBusy = false;
async function wantTimes(blocks) {
  const todo = [...new Set(blocks)].filter((b) => !app.times.has(b));
  if (!todo.length || timesBusy) return;
  timesBusy = true;
  try { await Promise.all(todo.map(async (b) => app.times.set(b, (await app.chain.client.getBlock({ blockNumber: b })).timestamp))); render(); } catch { /* tried again on the next refresh */ } finally { timesBusy = false; }
}

// ---- session ----
let unlisten = () => {};
/** Forget everything that belonged to the previous account or chain. */
function dropSession() {
  epoch++;
  unlisten();
  unlisten = () => {};
  app.session = emptySession();
  app.ui = {};
  app.tx = null;
  app.dialog.close();
}
async function login(wallet) {
  dropSession();
  const mine = epoch;
  try {
    const account = await connect(wallet.provider);
    const chainId = await walletChainId(wallet.provider);
    if (mine !== epoch) return;
    if (!account) throw new Error('钱包没有给出账户');
    attach(wallet, account, chainId);
  } catch (e) {
    if (mine !== epoch) return;
    const why = explain(e);
    app.loginError = why.kind === 'rejected' ? '你在钱包里拒绝了连接。' : why.text;
    render();
  }
}
function attach(wallet, account, chainId) {
  epoch++;
  app.loginError = null;
  app.session = { provider: wallet.provider, name: wallet.name, account, chainId, roles: new Map(), loading: true };
  const mine = epoch;
  const changed = async () => {
    dropSession();
    render();
    const at = epoch;
    const [next, id] = await Promise.all([walletAccount(wallet.provider), walletChainId(wallet.provider)]).catch(() => [null, null]);
    if (at !== epoch) return;
    if (next) attach(wallet, next, id); else render();
  };
  const gone = () => { dropSession(); render(); };
  wallet.provider.on?.('accountsChanged', changed);
  wallet.provider.on?.('chainChanged', changed);
  wallet.provider.on?.('disconnect', gone);
  unlisten = () => { wallet.provider.removeListener?.('accountsChanged', changed); wallet.provider.removeListener?.('chainChanged', changed); wallet.provider.removeListener?.('disconnect', gone); };
  render();
  refreshRoles().catch((e) => { app.error = explain(e).text; }).finally(() => { if (mine === epoch) { app.session.loading = false; render(); } });
}
const logout = () => { dropSession(); app.readOnly = false; render(); };
async function fixChain() {
  try { await switchChain(app.session.provider, app.deployment); } catch (e) { app.chainError = explain(e).kind === 'rejected' ? '你在钱包里拒绝了切换网络。' : '钱包没能切换。请在钱包里手动选择网络。'; render(); }
}

// ---- frame ----
const page = () => { const p = location.hash.slice(1); return PAGES[p] ? p : 'overview'; };
function loginPage() {
  const d = app.deployment;
  return h('main', { class: 'login' }, h('h1', {}, '智宠擂台合约管理'), h('p', {}, `${CHAIN_NAMES[d.chainId]}，链 ${d.chainId}`),
    h('div', { class: 'wallets' }, wallets.length ? wallets.map((w) => button(`用 ${w.name} 登录`, () => login(w), { class: 'primary', 'data-wallet': w.id, title: w.rdns })) : h('p', { class: 'msg warn' }, '没有找到浏览器钱包。安装一个支持以太坊的钱包扩展后刷新。')),
    app.loginError && h('p', { class: 'msg bad', role: 'alert' }, app.loginError), button('不登录，只看状态', () => { app.readOnly = true; render(); }, { class: 'quiet' }),
    h('p', { class: 'note' }, '登录只读取你的地址，再到链上查这个地址有哪些角色。页面不会要你的私钥或助记词。'));
}
function identity() {
  const { session } = app;
  if (!session.account) return h('div', { class: 'who' }, h('span', {}, '只读查看'), button('连接钱包', logout, { class: 'primary' }));
  const held = [...session.roles].filter(([, r]) => r.active).map(([id]) => ROLE_INFO[roleKey(id)]?.[0] ?? id);
  return h('div', { class: 'who' }, addr(session.account, null), h('span', { class: 'who-roles', title: held.join('、') }, session.loading ? '正在读取角色' : held.length ? (held.length > 3 ? `${held.slice(0, 2).join('、')} 等 ${held.length} 个角色` : held.join('、')) : '没有角色'), button('退出', logout, { class: 'quiet' }));
}
function banners() {
  const { session, deployment } = app;
  const out = [];
  if (!app.integrity.ok) out.push(h('div', { class: 'msg bad', role: 'alert' }, h('b', {}, '核对没有通过，写操作已停用。'), app.integrity.problems.map((p) => h('div', {}, p))));
  if (app.error) out.push(h('p', { class: 'msg bad', role: 'alert' }, `没能刷新，下面是区块 ${app.state.head.number} 的旧数据。${app.error}`));
  if (session.account && session.chainId !== deployment.chainId) out.push(h('div', { class: 'msg warn', role: 'alert', id: 'wrong-chain' }, h('b', {}, `钱包连着链 ${session.chainId}，这里管理的是${CHAIN_NAMES[deployment.chainId]}（${deployment.chainId}）。`), ' 切换前不能做任何修改。 ', button('切换网络', fixChain, { class: 'primary' }), app.chainError && h('div', {}, app.chainError)));
  else if (session.account && !session.loading && ![...session.roles.values()].some((r) => r.active)) out.push(h('p', { class: 'msg warn', id: 'no-role' }, h('b', {}, '这个地址没有任何管理角色，只能查看。'), ' 需要权限的话，请总管理员在“角色”里授予；或在钱包里换一个账户。'));
  return out;
}
function frame() {
  const current = page();
  const s = app.state;
  const open = app.derived?.queue.filter(isOpen).length ?? 0;
  const [title, view] = PAGES[current];
  const links = NAV.map(([group, ids]) => h('div', { class: 'nav-group' }, h('span', { class: 'nav-title' }, group), ids.map((id) => h('a', { href: `#${id}`, 'aria-current': id === current ? 'page' : null, class: id === 'emergency' ? 'stop' : null }, PAGES[id][0], id === 'queue' && open > 0 && h('span', { class: 'count', 'aria-label': `${open} 个` }, String(open))))));
  return [
    h('a', { class: 'skip', href: '#main', onclick: (e) => { e.preventDefault(); document.getElementById('main').focus(); } }, '跳到内容'),
    h('header', { class: 'top' }, h('span', { class: 'brand' }, '智宠擂台合约管理'), h('span', { class: 'net' }, `${CHAIN_NAMES[app.deployment.chainId]} ${app.deployment.chainId}`, h('span', { class: 'num' }, `区块 ${formatDecimal(s.head.number, 0)}`)), identity()),
    h('nav', { class: `nav ${app.menu ? 'open' : ''}`, 'aria-label': '页面' }, button(title, () => { app.menu = !app.menu; render(); }, { class: 'nav-toggle', id: 'nav-toggle', 'aria-expanded': String(Boolean(app.menu)) }), h('div', { class: 'nav-list' }, links)),
    h('main', { id: 'main', tabindex: '-1' }, h('h1', {}, title), banners(), view(app)),
    app.tx && h('div', { class: `strip ${app.tx.kind}`, role: 'status' }, h('div', {}, h('b', {}, app.tx.title), ' ', h('span', {}, app.tx.text)), hash(app.tx.hash), button('知道了', () => { app.tx = null; render(); }, { class: 'quiet' })),
  ];
}
/** Re-rendering must not steal the keyboard: focus and caret go back to the same control. */
function render() {
  const a = document.activeElement;
  const inside = a && root.contains(a);
  const keep = inside && a.id ? { id: a.id, at: a.selectionStart ?? null } : null;
  const nth = inside && !a.id ? [...root.querySelectorAll('button,a,select,input,summary')].indexOf(a) : -1;
  const opened = [...root.querySelectorAll('details')].map((d) => d.open);
  const content = app.fatal ? h('main', { class: 'login' }, h('h1', {}, '不能启动'), app.fatal.map((p) => h('p', { class: 'msg bad', role: 'alert' }, p)))
    : !app.deployment ? h('main', { class: 'login' }, h('p', { role: 'status' }, '正在读取部署文件。'))
      : !app.session.account && !app.readOnly ? loginPage()
        : !app.state ? h('main', { class: 'login' }, h('p', { role: 'status' }, '正在核对合约并读取状态。'), app.error && h('p', { class: 'msg bad', role: 'alert' }, app.error))
          : frame();
  root.replaceChildren(...[content].flat().filter(Boolean));
  root.querySelectorAll('details').forEach((d, i) => { if (opened[i]) d.open = true; });
  const again = keep ? document.getElementById(keep.id) : nth >= 0 ? root.querySelectorAll('button,a,select,input,summary')[nth] : null;
  if (again) { again.focus({ preventScroll: true }); if (keep && keep.at !== null && again.setSelectionRange) try { again.setSelectionRange(keep.at, keep.at); } catch { /* not a text field */ } }
  tick();
}
function tick() {
  if (!app.state) return;
  const now = app.now();
  for (const el of document.querySelectorAll('[data-until]')) { const left = BigInt(el.dataset.until) - now; el.textContent = left > 0n ? formatSpan(left) : el.dataset.done; }
}

// ---- go ----
window.addEventListener('hashchange', () => { app.menu = false; render(); window.scrollTo(0, 0); });
setInterval(tick, 1000);
discoverWallets((list) => { wallets = list; if (!app.session.account) render(); });
try {
  app.deployment = await loadDeployment();
  app.chain = createChain(app.deployment);
  book = createLogBook(app.chain, { store: window.localStorage, onProgress: (p) => { app.scan = p; if (!app.derived) render(); } });
  render();
  await refresh();
  const every = app.deployment.chainId === 31337 ? 2000 : 15_000;
  const loop = async () => { if (!document.hidden) await refresh(); setTimeout(loop, every); };
  setTimeout(loop, every);
} catch (e) { app.fatal = [e.message]; render(); }
