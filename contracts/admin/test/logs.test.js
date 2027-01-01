import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeAbiParameters, encodeEventTopics, stringToHex } from 'viem';
import { ABI } from '../src/lib/contracts.js';
import { EVENT_TEXT, describeEvents } from '../src/lib/events.js';
import { RANGE, WATCHED, createLogBook, ranges } from '../src/lib/logs.js';
import { A, addresses } from './fixtures.js';

test('ranges cover every block once and stay under 1000', () => {
  for (const [a, b] of [[0n, 0n], [5n, 904n], [5n, 905n], [100n, 12345n]]) {
    const r = ranges(a, b);
    assert.equal(r[0][0], a);
    assert.equal(r.at(-1)[1], b);
    r.forEach(([x, y], i) => { assert.ok(y - x < 1000n && y >= x); if (i) assert.equal(x, r[i - 1][1] + 1n); });
  }
  assert.ok(RANGE < 1000n);
  assert.deepEqual(ranges(10n, 9n), []);
});

const grant = (block, account, index = 0) => {
  const event = ABI.PetAccessManager.find((e) => e.name === 'RoleGranted' && e.type === 'event');
  return { address: addresses.PetAccessManager, topics: encodeEventTopics({ abi: [event], args: { roleId: 1n, account } }),
    data: encodeAbiParameters(event.inputs.filter((i) => !i.indexed), [0, 1, true]), blockNumber: `0x${block.toString(16)}`, logIndex: `0x${index}`, transactionHash: `0x${'ab'.repeat(32)}` };
};
function fakeChain(logs, asked) {
  return { deployment: { chainId: 31337, deployBlock: 100n }, contracts: addresses, client: {
    getBlock: async () => ({ hash: '0xhash' }),
    request: async ({ method, params: [f] }) => {
      assert.equal(method, 'eth_getLogs');
      assert.match(f.fromBlock, /^0x/); assert.match(f.toBlock, /^0x/);
      assert.ok(BigInt(f.toBlock) - BigInt(f.fromBlock) < 1000n);
      asked.push([BigInt(f.fromBlock), BigInt(f.toBlock)]);
      return logs.filter((l) => BigInt(l.blockNumber) >= BigInt(f.fromBlock) && BigInt(l.blockNumber) <= BigInt(f.toBlock));
    } } };
}
test('scans from the deployment block, then only the new part, and survives a reorganisation near the head', async () => {
  const logs = [grant(150, A(50)), grant(4990, A(51))];
  const asked = [];
  const saved = new Map();
  const store = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) };
  const book = createLogBook(fakeChain(logs, asked), { store });
  assert.deepEqual((await book.upTo(5000n)).map((l) => l.args.account), [A(50), A(51)]);
  assert.equal(asked.map((r) => r[0]).reduce((a, b) => (a < b ? a : b)), 100n);
  asked.length = 0;
  logs[1] = grant(4991, A(52)); // the last blocks were replaced
  assert.deepEqual((await book.upTo(5005n)).map((l) => l.args.account), [A(50), A(52)]);
  assert.deepEqual(asked, [[4981n, 5005n]]);
  asked.length = 0;
  const again = createLogBook(fakeChain(logs, asked), { store });
  assert.equal((await again.upTo(5005n)).length, 2);
  assert.deepEqual(asked, [[4986n, 5005n]]);
});
test('logs from other contracts are ignored', async () => {
  const book = createLogBook(fakeChain([{ ...grant(150, A(50)), address: A(999) }], []));
  assert.equal((await book.upTo(200n)).length, 0);
});

const sample = (i) => (i.type === 'bytes32' && i.name === 'name' ? stringToHex('markupBps', { size: 32 }) : i.components ? Object.fromEntries(i.components.map((c) => [c.name, sample(c)])) : i.type === 'address' ? A(50) : i.type === 'address[]' ? [A(50), A(51)] : i.type === 'bool' ? true
  : i.type === 'string' ? 'x' : i.type === 'bytes' ? '0xdeadbeef' : i.type.startsWith('bytes') ? `0x${'41'.repeat(Number(i.type.slice(5)))}` : i.type === 'uint8' ? 1 : 2n);
test('every watched event reads as a sentence', () => {
  const logs = Object.entries(WATCHED).flatMap(([contract, names]) => names.map((eventName) => {
    const e = ABI[contract].find((x) => x.type === 'event' && x.name === eventName);
    return { contract, eventName, args: Object.fromEntries(e.inputs.map((i) => [i.name, sample(i)])), block: 1n, index: 0, tx: '0x1' };
  }));
  const out = describeEvents(logs, addresses);
  assert.equal(out.length, logs.length);
  for (const e of out) { assert.match(e.title, /[\u4e00-\u9fff]/, e.name); assert.doesNotMatch(`${e.title}${e.detail}`, /undefined|NaN|\[object/, e.name); }
  for (const l of logs) assert.ok(EVENT_TEXT[l.eventName]);
});
test('an operation run through the manager is credited to the account that scheduled it', () => {
  const id = `0x${'1'.repeat(64)}`;
  const l = (contract, eventName, args) => ({ contract, eventName, args, block: 1n, index: 0, tx: '0xt' });
  const out = describeEvents([{ ...l('PetAccessManager', 'OperationScheduled', { operationId: id, nonce: 1, schedule: 1, caller: A(50), target: addresses.FeeOracle, data: '0xdeadbeef' }), tx: '0xs' },
    l('PetAccessManager', 'OperationExecuted', { operationId: id, nonce: 1 }), l('ReservePool', 'Unpaused', { account: addresses.PetAccessManager })], addresses);
  assert.equal(out[0].who, A(50));
});
