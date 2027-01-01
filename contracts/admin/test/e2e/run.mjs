// End-to-end scenarios in the real page. Every result is checked on the chain, not only on the screen.
//   node test/e2e/run.mjs [--shots <dir>] [--only <text>]
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { encodeAbiParameters, encodeFunctionData, keccak256, maxUint256 } from 'viem';
import { ABI, ROLE, selectorOf } from '../../src/lib/contracts.js';
import { ACTIONS, buildCall, readForm } from '../../src/lib/actions.js';
import { createChain, loadConsts, loadState } from '../../src/lib/chain.js';
import { parseDeployment } from '../../src/lib/contracts.js';
import { prepare } from '../../src/lib/tx.js';
import { openTab, sleep, startBrowser, startChain, startPage, who } from './env.mjs';

const argv = process.argv.slice(2);
const opt = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : null);
const shots = opt('--shots') && resolve(opt('--shots'));
const only = opt('--only');
const list = [];
const scenario = (name, run) => list.push({ name, run });
const usd = (n) => BigInt(Math.round(n * 1e6));
const mined = (r, status) => assert.equal(r.status, status);

/** Gives `to` pbUSD through the real deposit path. */
async function givePbUSD(c, to, amount) {
  mined(await c.write(who.deployer, 'MockUSD', 'approve', [c.at.ReservePool, amount]), 'success');
  mined(await c.write(who.deployer, 'ReservePool', 'deposit', [amount, to]), 'success');
}
/** Two of the three validators sign a round result. */
async function submitResult(c, round, root, total) {
  const signers = [who.v1, who.v2, who.v3].sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1)).slice(0, 2);
  const sigs = [];
  for (const s of signers) sigs.push(await s.signTypedData({ domain: { name: 'ProveOrBreakResults', version: '1', chainId: 31337, verifyingContract: c.at.ResultOracle }, types: { Result: [{ name: 'round', type: 'uint256' }, { name: 'root', type: 'bytes32' }, { name: 'total', type: 'uint256' }] }, primaryType: 'Result', message: { round, root, total } }));
  mined(await c.write(who.nobody, 'ResultOracle', 'submitResult', [round, root, total, sigs]), 'success');
}

scenario('admin logs in with the wallet and sees its roles', async ({ c, tab }) => {
  const t = await tab({ account: who.admin });
  await t.login();
  assert.match(await t.text('.who'), /总管理员/);
  assert.equal(await t.page.$('#no-role'), null);
  await t.waitText(/每个 pbUSD 都有储备/);
  await t.go('roles');
  await t.waitText(new RegExp(`总管理员[\\s\\S]*${who.admin.address.slice(-4)}`), '#main');
  assert.equal((await t.buttonState('授予角色')).disabled, false);
  assert.ok(!t.wallet.calls.some((m) => /sign|send/i.test(m)), 'login signs nothing');
});
scenario('legacy window.ethereum wallet also works', async ({ tab }) => {
  const t = await tab({ account: who.guardian, legacy: true });
  await t.login('用 浏览器内置钱包 登录');
  assert.match(await t.text('.who'), /守护者/);
});
scenario('an address with no role gets a read-only view and a clear message', async ({ tab }) => {
  const t = await tab({ account: who.nobody });
  await t.login();
  assert.match(await t.waitText(/没有任何管理角色/, '#no-role'), /只能查看/);
  for (const [page, label] of [['roles', '授予角色'], ['params', '修改'], ['emergency', '暂停'], ['funds', '提取']]) { await t.go(page); const b = await t.buttonState(label); assert.ok(b.disabled, `${page} ${label}`); assert.match(b.title, /需要角色/); }
});
scenario('wrong chain: writes are off, the page offers to add and switch, then works', async ({ tab }) => {
  const t = await tab({ account: who.guardian, chainId: 1 });
  await t.login();
  await t.waitText(/钱包连着链 1/, '#wrong-chain');
  await t.go('emergency');
  assert.ok((await t.buttonState('暂停')).disabled);
  await t.click('切换网络');
  await t.page.waitForFunction(() => !document.querySelector('#wrong-chain') && document.querySelector('.who .hex'));
  assert.equal(t.wallet.chainId, 31337);
  assert.deepEqual(t.wallet.added.nativeCurrency, { name: 'TAO', symbol: 'TAO', decimals: 18 });
  await t.waitText(/守护者/, '.who');
  await t.go('emergency');
  assert.equal((await t.buttonState('暂停')).disabled, false);
});
scenario('changing account or chain drops the open dialog and the old roles', async ({ tab }) => {
  const t = await tab({ account: who.guardian });
  await t.login();
  await t.go('emergency');
  await t.click('暂停', { scope: '.breakers li', near: 'GasTank' });
  await t.review();
  t.wallet.account = who.nobody;
  await t.emit('accountsChanged', [who.nobody.address]);
  await t.waitText(/没有任何管理角色/);
  assert.equal(await t.page.$eval('dialog', (d) => d.open), false);
  assert.doesNotMatch(await t.text('.who'), /守护者/);
  t.wallet.account = null;
  await t.emit('accountsChanged', []);
  await t.waitText(/用 测试钱包 登录/);
});
scenario('price change with a delay: schedule, too early, wait, execute, value changed on chain', async ({ c, tab }) => {
  const t = await tab({ account: who.pricing });
  await t.login();
  await t.go('params');
  await t.click('修改', { scope: '#main tr', near: '训练价格' });
  await t.fill('price', '100.000001');
  await t.next();
  await t.waitText(/超出允许范围：0 pbUSD 到 100 pbUSD/, 'dialog');
  await t.fill('price', '0.25');
  await t.next();
  const shown = await t.review();
  for (const re of [/进入队列/, /FeeOracle/, new RegExp(c.at.FeeOracle), /setPrice\(uint8,uint256,bool\)/, /训练/, /0\.05 pbUSD/, /0\.25 pbUSD/, /定价 PRICING（你有）/, /排队和到时执行都会成功/]) assert.match(shown, re);
  await t.click('用钱包签名，加入队列', { scope: 'dialog' });
  await t.waitText(/已加入队列/, 'dialog');
  assert.equal(t.wallet.sent[0].to, c.at.PetAccessManager);
  assert.deepEqual(await c.read('FeeOracle', 'priceOf', 1), [usd(0.05), true], 'not changed yet');
  await t.done();
  await t.go('queue');
  await t.waitText(/动作价格[\s\S]*0\.25 pbUSD[\s\S]*等待中/, '.queue');
  assert.ok((await t.buttonState('执行', '.queue')).disabled);
  const early = await c.write(who.pricing, 'FeeOracle', 'setPrice', [1, usd(0.25), true], { gas: 300_000n });
  mined(early, 'reverted');
  await c.advance(3600);
  await t.waitText(/可以执行/, '.queue');
  await t.click('执行', { scope: '.queue' });
  assert.match(await t.review(), /等待时间已过/);
  await t.click('用钱包签名，修改价格', { scope: 'dialog' });
  await t.waitText(/已执行，链上状态已改变/, 'dialog');
  assert.deepEqual(await c.read('FeeOracle', 'priceOf', 1), [usd(0.25), true]);
  await t.done();
  await t.go('params');
  await t.waitText(/训练价格\s+0\.25 pbUSD/, '#main');
});
scenario('blacklisting an address: its transfer and its game action are refused, and lifting it restores both', async ({ c, tab }) => {
  await givePbUSD(c, who.user.address, usd(10));
  mined(await c.write(who.user, 'PbUSD', 'approve', [c.at.PetGateway, maxUint256]), 'success');
  const act = async (nonce) => {
    const a = { user: who.user.address, kind: 1, ref: `0x${'00'.repeat(32)}`, maxFee: usd(5), nonce, deadline: maxUint256 };
    const sig = await who.user.signTypedData({ domain: { name: 'ProveOrBreak', version: '1', chainId: 31337, verifyingContract: c.at.IntentVerifier }, primaryType: 'Action', message: a,
      types: { Action: [['user', 'address'], ['kind', 'uint8'], ['ref', 'bytes32'], ['maxFee', 'uint256'], ['nonce', 'uint256'], ['deadline', 'uint256']].map(([name, type]) => ({ name, type })) } });
    return c.write(who.user, 'PetGateway', 'executeAction', [a, sig, { value: 0n, deadline: 0n, v: 0, r: a.ref, s: a.ref }], { gas: 900_000n });
  };
  mined(await act(0n), 'success');
  const t = await tab({ account: who.compliance });
  await t.login();
  await t.go('blacklist');
  await t.page.type('#q-blacklist', who.user.address);
  await t.click('查询');
  await t.waitText(/不在名单/, '.result');
  await t.click('加入黑名单', { scope: '.result' });
  await t.fill('reason', 'abuse-farming');
  await t.next();
  assert.match(await t.review(), /立即执行[\s\S]*不在名单\s+已拉黑/);
  await t.click('用钱包签名，加入黑名单', { scope: 'dialog' });
  await t.waitText(/已执行/, 'dialog');
  await t.done();
  await t.waitText(/批量开号/, '#main table');
  assert.equal(await c.read('AccountPolicy', 'isBlacklisted', who.user.address), true);
  await sleep(1100);
  mined(await act(1n), 'reverted');
  mined(await c.write(who.user, 'PbUSD', 'transfer', [who.nobody.address, 1n], { gas: 200_000n }), 'reverted');
  await assert.rejects(c.rpc.simulateContract({ account: who.user, address: c.at.PbUSD, abi: ABI.PbUSD.concat(ABI.AccountPolicy.filter((e) => e.type === 'error')), functionName: 'transfer', args: [who.nobody.address, 1n] }), /AccountBlocked/);
  await t.click('移出', { scope: '#main table' });
  await t.fill('reason', 'review-cleared');
  await t.next();
  await t.review();
  await t.click('用钱包签名，移出黑名单', { scope: 'dialog' });
  await t.waitText(/已执行/, 'dialog');
  mined(await act(1n), 'success');
});
scenario('a system contract or an admin cannot be blacklisted: the page shows the contract\'s refusal', async ({ c, tab }) => {
  const t = await tab({ account: who.compliance });
  await t.login();
  await t.go('blacklist');
  await t.click('直接填写地址拉黑');
  await t.fill('account', c.at.Treasury);
  await t.fill('reason', 'sanctions');
  await t.next();
  assert.match(await t.review(), /会失败[\s\S]*不能拉黑/);
  assert.ok((await t.buttonState('用钱包签名，加入黑名单', 'dialog')).disabled);
  assert.equal(t.wallet.sent.length, 0);
});
scenario('granting a VIP tier, then removing it', async ({ c, tab }) => {
  const t = await tab({ account: who.vip });
  await t.login();
  await t.go('vip');
  assert.match(await t.text('#main'), /VIP 不能绕过安全检查/);
  await t.click('添加 VIP');
  await t.fill('account', who.boss.address);
  await t.fill('tier', '3');
  await t.next();
  assert.match(await t.review(), /普通用户\s+VIP 3[\s\S]*永久/);
  await t.click('用钱包签名，设置 VIP', { scope: 'dialog' });
  await t.waitText(/已执行/, 'dialog');
  assert.equal(await c.read('AccountPolicy', 'tierOf', who.boss.address), 3);
  await t.done();
  await t.waitText(/VIP 3\s+长期有效/, '#main table');
  await t.click('移出', { scope: '#main table' });
  await t.next();
  await t.review();
  await t.click('用钱包签名，设置 VIP', { scope: 'dialog' });
  await t.waitText(/已执行/, 'dialog');
  assert.equal(await c.read('AccountPolicy', 'tierOf', who.boss.address), 0);
});
scenario('guardian pauses at once with a typed confirmation; only admin unpauses, after the delay', async ({ c, tab }) => {
  const t = await tab({ account: who.guardian });
  await t.login();
  await t.go('emergency');
  await t.click('暂停', { scope: '.breakers li', near: 'PrizePool' });
  await t.review();
  const label = '用钱包签名，暂停';
  assert.ok((await t.buttonState(label, 'dialog')).disabled, 'needs the phrase');
  await t.confirm('PrizePoo');
  assert.ok((await t.buttonState(label, 'dialog')).disabled);
  await t.page.type('#confirm', 'l');
  await t.click(label, { scope: 'dialog' });
  await t.waitText(/已执行/, 'dialog');
  assert.equal(await c.read('PrizePool', 'paused'), true);
  await t.done();
  await t.waitText(/PrizePool\s+已暂停/, '.breakers');
  assert.ok((await t.buttonState('解除暂停', '.breakers')).disabled, 'guardian cannot unpause');
  await t.as(who.admin);
  await t.go('emergency');
  await t.click('解除暂停', { scope: '.breakers li', near: 'PrizePool' });
  assert.match(await t.review(), /进入队列/);
  await t.confirm('PrizePool');
  await t.click('用钱包签名，加入队列', { scope: 'dialog' });
  await t.waitText(/已加入队列/, 'dialog');
  await t.done();
  assert.equal(await c.read('PrizePool', 'paused'), true);
  await c.advance(3600);
  await t.go('queue');
  await t.click('执行', { scope: '.queue > li', near: 'PrizePool' });
  await t.review();
  await t.confirm('PrizePool');
  await t.click('用钱包签名，解除暂停', { scope: 'dialog' });
  await t.waitText(/已执行/, 'dialog');
  assert.equal(await c.read('PrizePool', 'paused'), false);
});
scenario('guardian cancels a queued treasury withdrawal; it can no longer run', async ({ c, tab }) => {
  await givePbUSD(c, c.at.Treasury, usd(50));
  const t = await tab({ account: who.treasury });
  await t.login();
  await t.go('funds');
  await t.click('提取', { scope: '#main section', near: '国库' });
  await t.fill('to', who.nobody.address);
  await t.fill('amount', '40');
  await t.next();
  await t.review();
  await t.confirm('Treasury');
  await t.click('用钱包签名，加入队列', { scope: 'dialog' });
  await t.waitText(/已加入队列/, 'dialog');
  await t.as(who.guardian);
  await t.go('queue');
  await t.waitText(/从国库提取 pbUSD[\s\S]*40 pbUSD/, '.queue');
  await t.click('取消', { scope: '.queue > li', near: '从国库提取' });
  assert.match(await t.review(), /立即取消[\s\S]*要取消的操作/);
  await t.click('用钱包签名，取消排队', { scope: 'dialog' });
  await t.waitText(/已取消，这条操作不会再执行/, 'dialog');
  await c.advance(3601);
  mined(await c.write(who.treasury, 'Treasury', 'withdraw', [who.nobody.address, usd(40)], { gas: 300_000n }), 'reverted');
  assert.equal(await c.read('PbUSD', 'balanceOf', c.at.Treasury) >= usd(50), true);
  await t.done();
  await t.waitText(/从国库提取 pbUSD[\s\S]*已取消/, '#main table');
});
scenario('rejecting in the wallet: a clear message, nothing sent, and it can be tried again', async ({ c, tab }) => {
  const t = await tab({ account: who.compliance });
  await t.login();
  await t.go('blacklist');
  await t.click('直接填写地址拉黑');
  await t.fill('account', who.spare.address);
  await t.fill('reason', 'sanctions');
  await t.next();
  await t.review();
  t.wallet.reject = 'eth_sendTransaction';
  await t.click('用钱包签名，加入黑名单', { scope: 'dialog' });
  await t.waitText(/你拒绝了签名[\s\S]*链上没有任何变化/, 'dialog');
  assert.equal(t.wallet.sent.length, 0);
  assert.equal(await c.read('AccountPolicy', 'isBlacklisted', who.spare.address), false);
  t.wallet.reject = null;
  await t.click('重新核对', { scope: 'dialog' });
  await t.review();
  await t.click('用钱包签名，加入黑名单', { scope: 'dialog' });
  await t.waitText(/已执行/, 'dialog');
});
scenario('without the role the chain itself refuses, for every restricted setter of the modules', async ({ c }) => {
  const calls = { ReservePool: [['pause'], ['unpause'], ['setRedeemFee', 1n], ['lowerLimits', 0n, usd(20000)], ['raiseLimits', usd(2e6), usd(2e6)]], Treasury: [['withdraw', who.nobody.address, 1n]],
    AccountPolicy: [['blacklist', who.user.address, keccak256('0x01')], ['setVip', who.nobody.address, 3, 2n ** 64n - 1n], ['setMinInterval', 0n]], FeeOracle: [['setRate', usd(301)], ['setPrice', 0, 0n, true], ['setMarkup', 0n]],
    GasTank: [['withdraw', 10n ** 9n]], ResultOracle: [['setChallengePeriod', 600n], ['veto', 1n, keccak256('0x01')]], PetGateway: [['setGasOverheads', 1, 1, 1]], PetAccessManager: [['grantRole', 0n, who.nobody.address, 3600], ['revokeRole', 1n, who.guardian.address]] };
  let n = 0;
  for (const [contract, fns] of Object.entries(calls)) for (const [fn, ...args] of fns) { mined(await c.write(who.nobody, contract, fn, args, { gas: 400_000n }), 'reverted'); n++; }
  assert.equal(n, 18);
});
scenario('role lost while the wallet is open: the mined failure is explained', async ({ c, tab }) => {
  const t = await tab({ account: who.rate });
  await t.login();
  await c.advance(3601);
  await t.go('params');
  await sleep(2500);
  await t.click('修改', { scope: '#main tr', near: 'TAO 汇率' });
  await t.fill('rate', '310');
  await t.next();
  await t.review();
  t.wallet.beforeSend = async () => { t.wallet.beforeSend = null; mined(await c.write(who.rate, 'PetAccessManager', 'renounceRole', [BigInt(ROLE.RATE), who.rate.address]), 'success'); };
  const before = await c.read('FeeOracle', 'rate');
  await t.click('用钱包签名，更新汇率', { scope: 'dialog' });
  const text = await t.waitText(/链上执行失败/, 'dialog');
  assert.match(text, /没有调用这个功能的角色/);
  assert.equal(await c.read('FeeOracle', 'rate'), before);
  assert.equal(t.wallet.sent.length, 1);
});
scenario('state changes between review and signing: nothing is sent until it is reviewed again', async ({ c, tab }) => {
  const t = await tab({ account: who.limits });
  await t.login();
  await t.go('params');
  await t.click('修改', { scope: '#main tr', near: '调低铸造' });
  await t.fill('mintLimit', '400000');
  await t.fill('redeemLimit', '500000');
  await t.next();
  await t.review();
  mined(await c.write(who.limits, 'ReservePool', 'lowerLimits', [usd(900000), usd(900000)]), 'success');
  await t.click('用钱包签名，调低限额', { scope: 'dialog' });
  assert.match(await t.waitText(/链上状态在你核对期间变了/, 'dialog'), /900,000 pbUSD/);
  assert.equal(t.wallet.sent.length, 0);
  await t.click('用钱包签名，调低限额', { scope: 'dialog' });
  await t.waitText(/已执行/, 'dialog');
  assert.equal(await c.read('ReservePool', 'mintLimit'), usd(400000));
});
scenario('wallet switched behind the page\'s back: the transaction is not sent', async ({ tab }) => {
  const t = await tab({ account: who.compliance });
  await t.login();
  await t.go('blacklist');
  await t.click('直接填写地址拉黑');
  await t.fill('account', who.newAdmin.address);
  await t.fill('reason', 'sanctions');
  await t.next();
  await t.review();
  t.wallet.account = who.admin; // no accountsChanged event
  await t.click('用钱包签名，加入黑名单', { scope: 'dialog' });
  await t.waitText(/账户已经换了/, 'dialog');
  t.wallet.account = who.compliance; t.wallet.chainId = 1;
  await t.click('重新核对', { scope: 'dialog' });
  await t.review();
  await t.click('用钱包签名，加入黑名单', { scope: 'dialog' });
  await t.waitText(/连着链 1/, 'dialog');
  assert.equal(t.wallet.sent.length, 0);
});
scenario('results and prizes: approve and fund a round, then veto it inside the challenge period', async ({ c, tab }) => {
  await givePbUSD(c, who.boss.address, usd(100));
  const root = keccak256(encodeAbiParameters([{ type: 'string' }], ['round 7']));
  await submitResult(c, 7n, root, usd(80));
  const t = await tab({ account: who.boss });
  await t.login();
  await t.go('results');
  await t.waitText(/7[\s\S]*挑战期/, '#main table');
  await t.click('注资', { scope: '#main tr', near: '挑战期' });
  assert.equal(await t.page.$eval('#f-amount', (e) => e.value), '80');
  await t.next();
  await t.waitText(/先授权 80 pbUSD/, 'dialog');
  await t.click('先授权', { scope: 'dialog' });
  await t.next();
  await t.review();
  await t.click('用钱包签名，授权', { scope: 'dialog' });
  await t.click('继续注资', { scope: 'dialog', timeout: 20_000 });
  await t.review();
  await t.click('用钱包签名，注资', { scope: 'dialog' });
  await t.waitText(/已执行/, 'dialog');
  assert.equal(await c.read('PrizePool', 'funded', 7n), usd(80));
  assert.equal(await c.read('PbUSD', 'allowance', who.boss.address, c.at.PrizePool), 0n, 'no allowance left behind');
  await t.as(who.result);
  await t.go('results');
  await t.click('否决', { scope: '#main tr', near: '挑战期' });
  await t.fill('reason', 'bad-result');
  await t.next();
  assert.match(await t.review(), new RegExp(root));
  await t.confirm('veto');
  await t.click('用钱包签名，否决', { scope: 'dialog' });
  await t.waitText(/已执行/, 'dialog');
  assert.equal((await c.read('ResultOracle', 'resultOf', 7n)).finalAt, 0n);
  await t.done();
  await t.waitText(/已否决/, '#main table');
});
scenario('validators: unsorted input is sorted, replaced after the delay', async ({ c, tab }) => {
  const t = await tab({ account: who.result });
  await t.login();
  await t.go('results');
  await t.waitText(new RegExp(who.v1.address.slice(-4)), '.people');
  await t.click('更换验证者或门槛');
  const next = [who.v3, who.spare, who.v1, who.newAdmin].map((a) => a.address);
  await t.fill('validators', next.join('\n'));
  await t.fill('threshold', '2');
  await t.next();
  await t.waitText(/超出允许范围：3 到 4/, 'dialog');
  await t.fill('threshold', '3');
  await t.next();
  await t.review();
  await t.confirm('setValidators');
  await t.click('用钱包签名，加入队列', { scope: 'dialog' });
  await t.waitText(/已加入队列/, 'dialog');
  await t.done();
  await c.advance(3600);
  await t.go('queue');
  await t.click('执行', { scope: '.queue > li', near: '更换验证者集合' });
  await t.review();
  await t.confirm('setValidators');
  await t.click('用钱包签名，更换验证者', { scope: 'dialog' });
  await t.waitText(/已执行/, 'dialog');
  assert.equal(await c.read('ResultOracle', 'threshold'), 3n);
  for (const a of next) assert.equal(await c.read('ResultOracle', 'isValidator', a), true);
  assert.equal(await c.read('ResultOracle', 'isValidator', who.v2.address), false);
});
scenario('gas tank: anyone funds it; a withdrawal goes through the queue to the operator\'s own account', async ({ c, tab }) => {
  const t = await tab({ account: who.tank });
  await t.login();
  await t.go('funds');
  const start = await c.rpc.getBalance({ address: c.at.GasTank });
  await t.click('充值');
  await t.fill('amount', '1.5');
  await t.next();
  assert.match(await t.review(), /不需要角色/);
  await t.click('用钱包签名，充值', { scope: 'dialog' });
  await t.waitText(/已执行/, 'dialog');
  assert.equal(await c.rpc.getBalance({ address: c.at.GasTank }), start + 15n * 10n ** 17n);
  await t.done();
  await t.click('提取', { scope: '#main section', near: 'Gas tank' });
  await t.fill('amount', '1');
  await t.next();
  await t.review();
  await t.confirm('GasTank');
  await t.click('用钱包签名，加入队列', { scope: 'dialog' });
  await t.waitText(/已加入队列/, 'dialog');
  await t.done();
  await c.advance(3600);
  await t.go('queue');
  await t.click('执行', { scope: '.queue > li', near: '从 gas tank 提取' });
  await t.review();
  await t.confirm('GasTank');
  const mine = await c.rpc.getBalance({ address: who.tank.address });
  await t.click('用钱包签名，提取', { scope: 'dialog' });
  await t.waitText(/已执行/, 'dialog');
  assert.equal(await c.rpc.getBalance({ address: c.at.GasTank }), start + 5n * 10n ** 17n);
  assert.ok(await c.rpc.getBalance({ address: who.tank.address }) > mine + 9n * 10n ** 17n);
});
scenario('roles: grant through the queue, the new holder can use it at once, then revoke', async ({ c, tab }) => {
  const t = await tab({ account: who.admin });
  await t.login();
  await t.go('roles');
  await t.click('授予角色');
  await t.fill('roleId', String(ROLE.PRICING));
  await t.fill('account', who.spare.address);
  await t.fill('executionDelay', '10m');
  await t.next();
  await t.waitText(/超出允许范围：1 小时/, 'dialog');
  await t.fill('roleId', String(ROLE.COMPLIANCE));
  await t.fill('executionDelay', '0');
  const go = async (verb, near) => {
    await t.review();
    await t.click('用钱包签名，加入队列', { scope: 'dialog' });
    await t.waitText(/已加入队列/, 'dialog');
    await t.done();
    await c.advance(3600);
    await t.go('queue');
    await t.click('执行', { scope: '.queue > li', near });
    await t.review();
    await t.click(`用钱包签名，${verb}`, { scope: 'dialog' });
    await t.waitText(/已执行/, 'dialog');
    await t.done();
  };
  await t.next();
  await go('授予角色', '授予角色');
  assert.deepEqual(await c.read('PetAccessManager', 'hasRole', BigInt(ROLE.COMPLIANCE), who.spare.address), [true, 0]);
  await t.go('roles');
  await t.waitText(new RegExp(who.spare.address.slice(-4)), '#main table');
  await t.click('撤销', { scope: '#main tr', near: who.spare.address.slice(-4) });
  await t.next();
  await go('撤销角色', '撤销角色');
  assert.equal((await c.read('PetAccessManager', 'hasRole', BigInt(ROLE.COMPLIANCE), who.spare.address))[0], false);
});
scenario('a contract with another permission manager: the page refuses to enable writes', async ({ c, tab }) => {
  // Simulated answer instead of a real migration: the page must not trust the address file blindly.
  const t = await tab({ account: who.guardian });
  await t.page.setRequestInterception(true);
  const sel = selectorOf('GasTank', 'authority');
  t.page.on('request', async (r) => {
    if (r.url().startsWith(c.url) && r.method() === 'POST' && r.postData()?.includes(sel)) {
      const body = JSON.parse(r.postData());
      const res = await (await fetch(c.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: r.postData() })).json();
      const items = Array.isArray(body) ? body : [body];
      for (const q of items) if (q.params?.[0]?.data === sel && q.params[0].to.toLowerCase() === c.at.GasTank.toLowerCase()) (Array.isArray(res) ? res : [res]).find((x) => x.id === q.id).result = `0x${who.nobody.address.slice(2).toLowerCase().padStart(64, '0')}`;
      return r.respond({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(res) });
    }
    return r.continue();
  });
  await t.page.reload();
  await t.login();
  await t.waitText(/核对没有通过，写操作已停用[\s\S]*GasTank 的权限合约不是/);
  await t.go('emergency');
  assert.ok((await t.buttonState('暂停')).disabled);
});
scenario('page security: CSP blocks inline script and foreign requests, text from the chain stays text', async ({ c, tab, page: site }) => {
  const t = await tab({ account: who.admin });
  await t.login();
  const res = await fetch(site.url);
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(await res.text(), /http-equiv="Content-Security-Policy"/);
  const r = await t.page.evaluate(async () => {
    const out = {};
    const s = document.createElement('script');
    try { s.textContent = 'window.__pwned = 1'; document.head.append(s); } catch { /* trusted types */ }
    out.inline = window.__pwned === undefined;
    try { document.body.insertAdjacentHTML('beforeend', '<img src=x>'); out.html = false; } catch { out.html = true; }
    out.fetch = await fetch('https://example.com/').then(() => false, () => true);
    return out;
  });
  assert.deepEqual(r, { inline: true, html: true, fetch: true });
  // A role label is free text chosen by an admin. Put markup in it and look at the log page.
  const data = encodeFunctionData({ abi: ABI.PetAccessManager, functionName: 'labelRole', args: [2n, '<img src=x onerror=alert(1)>'] });
  mined(await c.write(who.admin, 'PetAccessManager', 'schedule', [c.at.PetAccessManager, data, 0]), 'success');
  await c.advance(3600);
  mined(await c.write(who.admin, 'PetAccessManager', 'labelRole', [2n, '<img src=x onerror=alert(1)>']), 'success');
  await t.go('activity');
  await t.waitText(/<img src=x onerror=alert\(1\)>/, '#main');
  assert.equal(await t.page.$$eval('#main img', (x) => x.length), 0);
  t.problems.length = 0; // the violations provoked above
});
scenario('keyboard only: open, fill, and close a write dialog; focus returns to the button', async ({ tab }) => {
  const t = await tab({ account: who.compliance });
  await t.login();
  await t.go('blacklist');
  await t.page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.innerText === '直接填写地址拉黑').focus());
  await t.page.keyboard.press('Enter');
  await t.page.waitForSelector('#f-account');
  await t.page.keyboard.type(who.user.address);
  await t.page.keyboard.press('Enter');
  await t.waitText(/必须写明原因/, 'dialog');
  assert.equal(await t.page.evaluate(() => document.activeElement.id), 'f-reason');
  await t.page.keyboard.press('Escape');
  assert.equal(await t.page.$eval('dialog', (d) => d.open), false);
  assert.equal(await t.page.evaluate(() => document.activeElement.innerText), '直接填写地址拉黑');
});

scenario('every action the panel offers is accepted by the real contracts for the right role, with the delay it shows', async ({ c }) => {
  const chain = createChain(parseDeployment(c.json, 31337));
  await givePbUSD(c, c.at.Treasury, usd(50));
  await givePbUSD(c, who.boss.address, usd(50));
  mined(await c.write(who.boss, 'PbUSD', 'approve', [c.at.PrizePool, usd(5)]), 'success');
  mined(await c.write(who.compliance, 'AccountPolicy', 'blacklist', [who.user.address, keccak256('0x01')]), 'success');
  await submitResult(c, 9n, keccak256('0x09'), usd(10));
  const x = who.newAdmin.address;
  const forms = {
    'PetAccessManager.grantRole': ['admin', { roleId: '2', account: x, executionDelay: '1h' }], 'PetAccessManager.revokeRole': ['admin', { roleId: '2', account: who.pricing.address }],
    'PetAccessManager.renounceRole': ['rate', { roleId: '3', account: who.rate.address }], 'PetAccessManager.labelRole': ['admin', { roleId: '2', label: 'pricing' }],
    'PetAccessManager.setGrantDelay': ['admin', { roleId: '2', newDelay: '1d' }], 'PetAccessManager.setRoleAdmin': ['admin', { roleId: '2', admin: '9' }],
    'PetAccessManager.setTargetClosed': ['admin', { target: 'GasTank', closed: true }], 'PetAccessManager.setTargetAdminDelay': ['admin', { target: 'GasTank', newDelay: '1d' }],
    'PetAccessManager.setTargetFunctionRole': ['admin', { target: 'GasTank', selectors: 'GasTank.withdraw', roleId: '5' }],
    'ReservePool.setRedeemFee': ['pricing', { redeemFeeBps: '0.5' }], 'ReservePool.lowerLimits': ['limits', { mintLimit: '5', redeemLimit: '20000' }], 'ReservePool.raiseLimits': ['limits', { mintLimit: '2000000', redeemLimit: '2000000' }],
    'Treasury.withdraw': ['treasury', { to: x, amount: '50' }], 'GasTank.setLimits': ['tank', { maxGasPrice: '500', maxPerTx: '0.1', dailyBudget: '100', dailyFreeBudget: '100' }], 'GasTank.withdraw': ['tank', { amount: '2' }], 'GasTank.fund': ['nobody', { amount: '0.000000001' }],
    'AccountPolicy.blacklist': ['compliance', { account: x, reason: 'sanctions' }], 'AccountPolicy.unblacklist': ['compliance', { account: who.user.address, reason: 'review-cleared' }], 'AccountPolicy.protect': ['admin', { accounts: x }],
    'AccountPolicy.setVip': ['vip', { account: x, tier: '3', expiry: 'forever' }], 'AccountPolicy.setTier': ['pricing', { tier: '3', freePerDay: '100', actionsPerDay: '10000', discountBps: '100' }], 'AccountPolicy.setMinInterval': ['pricing', { minInterval: '1h' }],
    'FeeOracle.setRate': ['rate', { rate: '330' }], 'FeeOracle.setPrice': ['pricing', { op: '6', price: '100', freeEligible: false }], 'FeeOracle.setMarkup': ['pricing', { markupBps: '100' }], 'PetGateway.setGasOverheads': ['tank', { base: '150000', paid: '0', session: '150000' }],
    'ResultOracle.veto': ['result', { round: '9', reason: 'bad-result' }], 'ResultOracle.setValidators': ['result', { validators: [who.v1, who.v2].map((a) => a.address).join(' '), threshold: '2' }], 'ResultOracle.setChallengePeriod': ['result', { challengePeriod: '7d' }],
    'PrizePool.fund': ['boss', { round: '9', amount: '5' }], 'PbUSD.approve': ['boss', { spender: c.at.PrizePool, amount: '7' }],
  };
  const delayed = new Set(['admin', 'pricing', 'tank', 'treasury']);
  const run = async (id, by, text) => {
    const action = ACTIONS.get(id);
    const state = await loadState(chain, await loadConsts(chain));
    const r = readForm(action, text, state, await c.now());
    assert.ok(r.ok, `${id}: ${JSON.stringify(r.errors)}`);
    const review = await prepare(chain, who[by].address, { to: c.at[action.contract], data: buildCall(action, r.values), value: action.value?.(r.values) ?? 0n }, state);
    assert.deepEqual(review.problems, [], id);
    const wait = !action.open && (delayed.has(by) || ['ReservePool.raiseLimits', 'ResultOracle.setValidators', 'ResultOracle.setChallengePeriod'].includes(id));
    assert.equal(review.mode, wait ? 'schedule' : 'direct', id);
    if (wait) assert.deepEqual([review.rehearsal.error, review.access.delay], [null, 3600n], `${id} ${review.rehearsal.error?.text}`);
    return review;
  };
  const seen = new Set();
  for (const [id, [by, text]] of Object.entries(forms)) if (id !== 'FeeOracle.setRate' && id !== 'ResultOracle.veto') { await run(id, by, text); seen.add(id); }
  await run('ResultOracle.veto', ...forms['ResultOracle.veto']); seen.add('ResultOracle.veto');
  await c.advance(3601);
  await run('FeeOracle.setRate', ...forms['FeeOracle.setRate']); seen.add('FeeOracle.setRate');
  for (const m of ['ReservePool', 'AccountPolicy', 'GasTank', 'ResultOracle', 'PrizePool', 'PetGateway']) {
    await run(`${m}.pause`, 'guardian', {}); seen.add(`${m}.pause`);
    mined(await c.write(who.guardian, m, 'pause'), 'success');
    await run(`${m}.unpause`, 'admin', {}); seen.add(`${m}.unpause`);
  }
  assert.deepEqual([...ACTIONS.values()].filter((a) => !a.hidden && !seen.has(a.id)).map((a) => a.id), [], 'every offered action was tried');
  // The rehearsal really reports a future failure: here a delay below the minimum.
  const bad = await prepare(chain, who.admin.address, { to: c.at.PetAccessManager, data: encodeFunctionData({ abi: ABI.PetAccessManager, functionName: 'grantRole', args: [2n, x, 1] }), value: 0n }, { consts: {}, addresses: c.at });
  assert.match(bad.rehearsal.error.text, /不能短于/);
});

// ---- run: every scenario on its own chain snapshot, one after the other ----
const c = await startChain();
let site; let browser;
let failed = 0;
try {
  [site, browser] = await Promise.all([startPage(c), startBrowser()]);
  for (const s of list.filter((x) => !only || x.name.includes(only))) {
    const snap = await c.req('evm_snapshot');
    const tabs = [];
    const started = Date.now();
    try {
      await s.run({ c, page: site, tab: async (o) => { const t = await openTab(browser, site.url, c, o); tabs.push(t); return t; } });
      const noise = tabs.flatMap((t) => t.problems);
      assert.deepEqual(noise, [], 'no page errors');
      console.log(`PASS  ${s.name}  (${Date.now() - started} ms)`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${s.name}\n${String(e.stack ?? e).split('\n').slice(0, 24).join('\n')}`);
      if (shots && tabs[0]) { mkdirSync(shots, { recursive: true }); await tabs[0].shot(join(shots, `FAIL-${list.indexOf(s)}.png`)).catch(() => {}); }
    } finally {
      await Promise.all(tabs.map((t) => t.close().catch(() => {})));
      await c.req('evm_revert', snap);
    }
  }
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
} finally {
  await browser?.close();
  site?.close();
  await c.close();
}
process.exitCode = failed ? 1 : 0;
