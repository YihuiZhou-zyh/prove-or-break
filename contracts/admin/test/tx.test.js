import assert from 'node:assert/strict';
import test from 'node:test';
import { Blocked, assertWallet, waitForReceipt } from '../src/lib/tx.js';
import { switchChain } from '../src/lib/wallet.js';
import { A } from './fixtures.js';

const wallet = (account, chainId) => ({ request: async ({ method }) => (method === 'eth_accounts' ? (account ? [account] : []) : `0x${chainId.toString(16)}`) });
test('the wallet must still be on the reviewed account and chain', async () => {
  await assertWallet(wallet(A(1).toLowerCase(), 945), A(1), 945);
  await assert.rejects(assertWallet(wallet(A(2), 945), A(1), 945), Blocked);
  await assert.rejects(assertWallet(wallet(null, 945), A(1), 945), Blocked);
  await assert.rejects(assertWallet(wallet(A(1), 1), A(1), 945), /链 1/);
});
test('receipt: waits for a late one, notices a replaced transaction, gives up in the end', async () => {
  let n = 0;
  const missing = async () => { throw new Error('not found'); };
  const late = { getTransactionReceipt: async () => (++n < 4 ? missing() : { status: 'success' }), getTransaction: async () => ({ nonce: 5 }), getTransactionCount: async () => 5 };
  assert.equal((await waitForReceipt(late, A(1), '0x1', { every: 1 })).status, 'success');
  assert.equal(await waitForReceipt({ ...late, getTransactionReceipt: missing, getTransactionCount: async () => 6 }, A(1), '0x1', { every: 1 }), null);
  await assert.rejects(waitForReceipt({ ...late, getTransactionReceipt: missing }, A(1), '0x1', { every: 1, timeout: 20 }), /超过/);
});
test('switching adds the network only when the wallet does not know it', async () => {
  const run = async (code) => { const calls = []; await switchChain({ request: async ({ method, params }) => { calls.push([method, params[0]]); if (method === 'wallet_switchEthereumChain' && code) throw Object.assign(new Error('x'), { code }); } }, { chainId: 945, rpcUrl: 'https://test.chain.opentensor.ai' }); return calls; };
  assert.deepEqual((await run()).map((c) => c[0]), ['wallet_switchEthereumChain']);
  const added = (await run(4902))[1][1];
  assert.deepEqual([added.chainId, added.rpcUrls[0], added.nativeCurrency.decimals, added.nativeCurrency.symbol], ['0x3b1', 'https://test.chain.opentensor.ai', 18, 'TAO']);
  await assert.rejects(run(4001));
});
