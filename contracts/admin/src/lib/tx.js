// The one path every write takes: prepare (read, simulate, decode) -> the operator reviews -> send (check again, sign, wait).
import { encodeAbiParameters, isAddressEqual, keccak256, numberToHex } from 'viem';
import { accessFor } from './access.js';
import { dangerOf, describeCall, diffRows, isNoop } from './actions.js';
import { MANAGED, SCHEDULES_SLOT, encode } from './contracts.js';
import { explain } from './errors.js';
import { walletAccount, walletChainId } from './wallet.js';

const M = 'PetAccessManager';
export class Blocked extends Error {}

/** Simulate one transaction as `account`. -> null when it would succeed, else { kind, text, name }. */
async function trial(client, tx, extra = {}) {
  try { await client.call({ account: tx.from, to: tx.to, data: tx.data, value: tx.value, ...extra }); return null; } catch (e) { return explain(e); }
}

/** Run a delayed call as if its waiting time were over, by overriding only its schedule entry. */
async function rehearse(chain, from, to, data) {
  const { client, contracts, read } = chain;
  const id = await read(M, 'hashOperation', [from, to, data]);
  const { timestamp } = await client.getBlock({ blockTag: 'latest' });
  const slot = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [id, BigInt(SCHEDULES_SLOT)]));
  const error = await trial(client, { from, to, data, value: 0n }, { stateOverride: [{ address: contracts[M], stateDiff: [{ slot, value: numberToHex(timestamp - 60n, { size: 32 }) }] }] });
  return error?.kind === 'network' ? { unavailable: true, text: error.text } : { error };
}

/**
 * request: { to, data, value } is the operation itself; { cancel: queueEntry } cancels a scheduled one.
 * -> review object with the exact transaction in `tx`. mode: direct | schedule | execute | waiting | denied | cancel
 */
export async function prepare(chain, account, request, state) {
  const { client, contracts, read } = chain;
  const { to, data, value = 0n } = request.cancel ? { to: request.cancel.target, data: request.cancel.data } : request;
  const call = describeCall(contracts, to, data, value);
  const review = { account, call, request, danger: null, problems: [], rows: [], access: null, when: null, rehearsal: null, prerequisite: null, noop: false };

  if (call.contract && MANAGED.includes(call.contract) && !isAddressEqual(await read(call.contract, 'authority'), contracts[M])) {
    throw new Blocked(`${call.contract} 现在的权限合约不是 PetAccessManager，已停用写操作。`);
  }

  if (request.cancel) {
    const tx = { from: account, to: contracts[M], data: encode(M, 'cancel', [request.cancel.caller, to, data]), value: 0n };
    const failure = await trial(client, tx);
    return { ...review, mode: 'cancel', tx, rows: diffRows(call, null), problems: failure ? [failure.text] : [] };
  }
  if (!call.known) throw new Blocked('本面板不会发送它无法解读的调用。');

  const action = call.action;
  const ctx = { read, account, state, addresses: contracts };
  const old = action.current ? await action.current(call.values, ctx) : null;
  review.rows = diffRows(call, old);
  review.noop = isNoop(review.rows) && !action.sameIsFine;
  review.danger = dangerOf(action, call.values);
  review.access = await accessFor(read, account, { contract: call.contract, fn: call.fn, values: call.values, address: to, selector: data.slice(0, 10), open: action.open });

  const direct = { from: account, to, data, value };
  const { access } = review;
  if (!access.allowed && !access.open) {
    // Still simulated, so that the operator sees the chain's own answer and not only ours.
    const failure = await trial(client, direct);
    return { ...review, mode: 'denied', tx: null, problems: [access.closed ? '这个合约已被封锁，任何角色都不能调用。' : failure?.text ?? '当前账户没有所需的角色。'] };
  }
  if (access.delay > 0n) {
    const id = await read(M, 'hashOperation', [account, to, data]);
    const [at, { timestamp }] = await Promise.all([read(M, 'getSchedule', [id]), client.getBlock({ blockTag: 'latest' })]);
    review.operationId = id;
    if (at === 0) {
      const tx = { from: account, to: contracts[M], data: encode(M, 'schedule', [to, data, 0]), value: 0n };
      const [failure, rehearsal] = await Promise.all([trial(client, tx), rehearse(chain, account, to, data)]);
      return { ...review, mode: 'schedule', tx, when: timestamp + access.delay, rehearsal, problems: failure ? [failure.text] : [] };
    }
    if (BigInt(at) > timestamp) return { ...review, mode: 'waiting', tx: null, when: BigInt(at), problems: ['同样的操作已经在队列里，还没到可执行时间。'] };
  }
  review.prerequisite = await action.prerequisite?.(call.values, ctx) ?? null;
  const failure = review.prerequisite ? null : await trial(client, direct);
  return { ...review, mode: access.delay > 0n ? 'execute' : 'direct', tx: direct, problems: failure ? [failure.text] : [] };
}

const fingerprint = (r) => JSON.stringify([r.mode, r.tx && { ...r.tx, value: String(r.tx.value) }, r.account, r.access?.roleId, String(r.access?.delay ?? ''), r.rows.map((x) => [x.before, x.after]), r.problems]);

/** Is the wallet still on the account and chain the review was made for? Throws Blocked otherwise. */
export async function assertWallet(provider, account, chainId) {
  const [now, id] = await Promise.all([walletAccount(provider), walletChainId(provider)]);
  if (!now || !isAddressEqual(now, account)) throw new Blocked('钱包里的账户已经换了，请重新核对。');
  if (id !== chainId) throw new Blocked(`钱包现在连着链 ${id}，不是 ${chainId}，交易没有发出。`);
}

/**
 * Sign and send a reviewed transaction. onStage: 'checking' | 'wallet' | 'pending' (with hash).
 * -> { status: 'success' | 'changed' | 'rejected' | 'reverted' | 'replaced' | 'unknown' | 'failed', text, hash, review }
 */
export async function send(chain, provider, review, state, onStage = () => {}) {
  const { client, deployment } = chain;
  onStage('checking');
  let gas;
  try {
    await assertWallet(provider, review.account, deployment.chainId);
    const again = await prepare(chain, review.account, review.request, state);
    if (fingerprint(again) !== fingerprint(review)) return { status: 'changed', review: again, text: '链上状态在你核对期间变了，请再看一遍新的内容。' };
    if (!again.tx || again.problems.length) return { status: 'failed', text: again.problems[0] ?? '现在不能发送。' };
    gas = await client.estimateGas({ account: review.tx.from, to: review.tx.to, data: review.tx.data, value: review.tx.value });
    await assertWallet(provider, review.account, deployment.chainId);
  } catch (e) {
    return { status: 'failed', text: e instanceof Blocked ? e.message : explain(e).text };
  }

  onStage('wallet');
  const { from, to, data, value } = review.tx;
  let hash;
  try {
    hash = await provider.request({ method: 'eth_sendTransaction', params: [{ from, to, data, value: numberToHex(value), gas: numberToHex(gas + gas / 4n), chainId: numberToHex(deployment.chainId) }] });
  } catch (e) {
    const why = explain(e);
    return { status: why.kind === 'rejected' ? 'rejected' : 'failed', text: why.text };
  }
  if (typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(hash)) return { status: 'unknown', text: '钱包没有返回交易哈希。请在钱包里查看这笔交易。' };
  onStage('pending', hash);
  try {
    const receipt = await waitForReceipt(client, review.account, hash);
    if (!receipt) return { status: 'replaced', hash, text: '同一账户的另一笔交易取代了它。如果你在钱包里点了加速，操作仍可能已经执行；如果点了取消，就没有执行。请以刷新后的页面为准。' };
    if (receipt.status === 'success') return { status: 'success', hash: receipt.transactionHash, block: receipt.blockNumber };
    return { status: 'reverted', hash, text: `${await whyReverted(client, review.tx, receipt.blockNumber)} 链上状态没有改变，只花掉了网络费。` };
  } catch (e) {
    return { status: 'unknown', hash, text: `还没有等到确认。交易可能仍在路上，请用交易哈希查询，不要马上重发。（${explain(e).text}）` };
  }
}

/**
 * Polls for the receipt itself instead of for new blocks: a node may show a block before its receipts.
 * -> the receipt, or null when the account's nonce moved past this transaction without it being mined.
 */
export async function waitForReceipt(client, account, hash, { timeout = 180_000, every = client.pollingInterval ?? 3000 } = {}) {
  const end = Date.now() + timeout;
  let nonce = null;
  let passed = 0;
  for (;;) {
    const receipt = await client.getTransactionReceipt({ hash }).catch(() => null);
    if (receipt) return receipt;
    nonce ??= await client.getTransaction({ hash }).then((t) => t.nonce, () => null);
    if (nonce !== null && await client.getTransactionCount({ address: account, blockTag: 'latest' }).catch(() => 0) > nonce && ++passed > 4) return null;
    if (Date.now() > end) throw new Error('等待超过 3 分钟');
    await new Promise((r) => setTimeout(r, every));
  }
}

/** A receipt carries no reason, so replay the call around the block that refused it. */
async function whyReverted(client, tx, block) {
  for (const blockNumber of [block - 1n, block]) {
    const error = await trial(client, tx, { blockNumber });
    if (error?.kind === 'reverted') return error.text;
  }
  return '重放时没有得到原因，可能是同一区块里别的交易先改变了状态。';
}
