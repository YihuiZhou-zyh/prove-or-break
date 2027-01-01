// Screenshots of every page at both widths and both themes, over a chain with something to show, plus layout checks.
//   node test/e2e/shots.mjs <dir>
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { encodeFunctionData, keccak256 } from 'viem';
import { ABI } from '../../src/lib/contracts.js';
import { reasonHash } from '../../src/lib/units.js';
import { openTab, startBrowser, startChain, startPage, who } from './env.mjs';

const dir = resolve(process.argv[2] ?? 'shots');
mkdirSync(dir, { recursive: true });
const usd = (n) => BigInt(Math.round(n * 1e6));
const call = (c, fn, ...args) => encodeFunctionData({ abi: ABI[c], functionName: fn, args });
const c = await startChain();
let site; let browser;
const wrong = [];
try {
  [site, browser] = await Promise.all([startPage(c), startBrowser()]);
  await c.write(who.deployer, 'MockUSD', 'approve', [c.at.ReservePool, usd(900000)]);
  await c.write(who.deployer, 'ReservePool', 'deposit', [usd(128450.25), who.boss.address]);
  await c.write(who.deployer, 'ReservePool', 'deposit', [usd(312.084), c.at.Treasury]);
  await c.write(who.boss, 'PbUSD', 'approve', [c.at.PrizePool, usd(1000)]);
  await c.write(who.boss, 'PrizePool', 'fund', [12n, usd(600)]);
  const signers = [who.v1, who.v2, who.v3].sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1)).slice(0, 2);
  for (const [round, total] of [[11n, usd(500)], [12n, usd(800)]]) {
    const root = keccak256(`0x${round.toString(16).padStart(2, '0')}`);
    const sigs = [];
    for (const s of signers) sigs.push(await s.signTypedData({ domain: { name: 'ProveOrBreakResults', version: '1', chainId: 31337, verifyingContract: c.at.ResultOracle }, types: { Result: [{ name: 'round', type: 'uint256' }, { name: 'root', type: 'bytes32' }, { name: 'total', type: 'uint256' }] }, primaryType: 'Result', message: { round, root, total } }));
    await c.write(who.nobody, 'ResultOracle', 'submitResult', [round, root, total, sigs]);
  }
  await c.write(who.result, 'ResultOracle', 'veto', [11n, reasonHash('bad-result')]);
  await c.write(who.compliance, 'AccountPolicy', 'blacklist', [who.user.address, reasonHash('abuse-farming')]);
  await c.write(who.compliance, 'AccountPolicy', 'blacklist', [who.spare.address, reasonHash('case-2041')]);
  await c.write(who.vip, 'AccountPolicy', 'setVip', [who.boss.address, 3, 2n ** 64n - 1n]);
  await c.write(who.vip, 'AccountPolicy', 'setVip', [who.newAdmin.address, 1, (await c.now()) + 86400n * 30n]);
  await c.write(who.treasury, 'PetAccessManager', 'schedule', [c.at.Treasury, call('Treasury', 'withdraw', who.nobody.address, usd(120)), 0]);
  await c.advance(3000);
  await c.write(who.pricing, 'PetAccessManager', 'schedule', [c.at.FeeOracle, call('FeeOracle', 'setPrice', 1, usd(0.08), true), 0]);
  await c.write(who.admin, 'PetAccessManager', 'schedule', [c.at.PetAccessManager, call('PetAccessManager', 'grantRole', 2n, who.newAdmin.address, 3600), 0]);
  await c.advance(700);
  await c.write(who.guardian, 'PrizePool', 'pause');

  const pages = ['overview', 'queue', 'roles', 'params', 'blacklist', 'vip', 'funds', 'results', 'emergency', 'activity', 'help'];
  const variants = [[1440, 900, 'light'], [1440, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']];
  const check = async (t, name) => {
    const r = await t.page.evaluate(() => {
      const w = document.documentElement.clientWidth;
      const over = document.documentElement.scrollWidth - w;
      const scope = document.querySelector('dialog[open]') ?? document;
      const out = [...scope.querySelectorAll('main *, .top *, dialog *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && b.right > w + 1 && getComputedStyle(e).position !== 'absolute' && !e.closest('thead'); }).slice(0, 3).map((e) => `${e.tagName}.${e.className} "${e.textContent.slice(0, 30)}"`);
      return { over, out };
    });
    if (r.over > 0 || r.out.length) wrong.push(`${name}: overflow ${r.over} ${r.out.join(' | ')}`);
  };
  await Promise.all(variants.map(async ([width, height, theme]) => {
    const t = await openTab(browser, site.url, c, { account: who.admin, width, height, theme });
    const tag = `${width}-${theme}`;
    await t.waitText(/登录/);
    await t.shot(join(dir, `${tag}-00-login.png`));
    await t.login();
    await t.waitText(/个操作在等待延时/);
    for (const [i, p] of pages.entries()) {
      await t.go(p);
      await new Promise((r) => setTimeout(r, 350));
      await check(t, `${tag} ${p}`);
      await t.shot(join(dir, `${tag}-${String(i + 1).padStart(2, '0')}-${p}.png`), { fullPage: true });
    }
    await t.go('params');
    await t.page.$eval('.advanced', (d) => { d.open = true; d.scrollIntoView(); });
    await check(t, `${tag} advanced`);
    await t.shot(join(dir, `${tag}-12-advanced.png`));
    await t.as(who.pricing);
    await t.go('params');
    await t.click('修改', { scope: '#main tr', near: '参赛价格' });
    await t.fill('price', '100.5');
    await new Promise((r) => setTimeout(r, 300));
    await t.shot(join(dir, `${tag}-20-form.png`));
    await t.fill('price', '0.15');
    await t.next();
    await t.review();
    await new Promise((r) => setTimeout(r, 250));
    await check(t, `${tag} review`);
    await t.shot(join(dir, `${tag}-21-review.png`));
    t.wallet.reject = 'eth_sendTransaction';
    await t.click('用钱包签名，加入队列', { scope: 'dialog' });
    await t.waitText(/你拒绝了签名/, 'dialog');
    await t.shot(join(dir, `${tag}-22-rejected.png`));
    await t.page.keyboard.press('Escape');
    t.wallet.reject = null;
    const n = variants.findIndex((v) => v[0] === width && v[2] === theme);
    await t.as(who.compliance);
    await t.go('blacklist');
    await t.click('直接填写地址拉黑');
    await t.fill('account', `0x${String(n + 1).repeat(40)}`);
    await t.fill('reason', 'sanctions');
    await t.next();
    await t.review();
    await t.click('用钱包签名，加入黑名单', { scope: 'dialog' });
    await t.waitText(/已执行/, 'dialog');
    await t.shot(join(dir, `${tag}-25-success.png`));
    await t.click('完成', { scope: 'dialog' });
    await new Promise((r) => setTimeout(r, 300));
    await t.shot(join(dir, `${tag}-26-strip.png`));
    await t.as(who.guardian);
    await t.go('emergency');
    const module = ['ReservePool', 'AccountPolicy', 'GasTank', 'ResultOracle'][n];
    await t.click('暂停', { scope: '.breakers li', near: module });
    await t.review();
    await t.confirm(module);
    await t.shot(join(dir, `${tag}-27-typed-confirm.png`));
    t.wallet.beforeSend = async () => { t.wallet.beforeSend = null; await c.write(who.guardian, module, 'pause'); }; // somebody else was faster
    await t.click('用钱包签名，暂停', { scope: 'dialog' });
    await t.waitText(/链上执行失败/, 'dialog');
    await t.shot(join(dir, `${tag}-28-reverted.png`));
    await t.page.keyboard.press('Escape');
    await t.as(who.nobody);
    await t.go('overview');
    t.wallet.chainId = 1;
    await t.emit('chainChanged', '0x1');
    await t.waitText(/钱包连着链 1/);
    await t.shot(join(dir, `${tag}-23-wrong-chain.png`));
    if (width < 500) { await t.click(await t.page.$eval('#nav-toggle', (e) => e.innerText.trim()), { scope: '.nav' }); await t.shot(join(dir, `${tag}-24-menu.png`)); }
    if (t.problems.length) wrong.push(`${tag}: ${t.problems.join('; ')}`);
  }));
  console.log(wrong.length ? wrong.join('\n') : 'no overflow, no page errors');
} finally {
  await browser?.close();
  site?.close();
  await c.close();
}
process.exitCode = wrong.length ? 1 : 0;
