import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeAbiParameters, encodeErrorResult } from 'viem';
import { ALL_ERRORS } from '../src/lib/contracts.js';
import { ERROR_TEXT, decodeRevert, explain, isUserRejection, revertData } from '../src/lib/errors.js';
import { A } from './fixtures.js';

const sample = (t) => (t === 'address' ? A(50) : t === 'string' ? 'x' : t.startsWith('bytes') ? `0x${'11'.repeat(Number(t.slice(5)))}` : t === 'bool' ? true : t === 'uint8' || t === 'uint32' ? 2 : 2n);

test('every custom error of every contract decodes into Chinese', () => {
  for (const e of ALL_ERRORS) {
    assert.ok(ERROR_TEXT[e.name], `no text for ${e.name}`);
    const data = encodeErrorResult({ abi: [e], errorName: e.name, args: e.inputs.map((i) => sample(i.type)) });
    const out = decodeRevert(data);
    assert.equal(out.name, e.name);
    assert.match(out.text, /[\u4e00-\u9fff]/);
    assert.doesNotMatch(out.text, /undefined|NaN|\[object/, e.name);
  }
});
test('no text is left over from an error that no longer exists', () => {
  const names = new Set(ALL_ERRORS.map((e) => e.name));
  assert.deepEqual(Object.keys(ERROR_TEXT).filter((n) => !names.has(n)), []);
});
test('plain reverts, panics, empty and unknown data', () => {
  const str = `0x08c379a0${encodeAbiParameters([{ type: 'string' }], ['nope']).slice(2)}`;
  const panic = `0x4e487b71${encodeAbiParameters([{ type: 'uint256' }], [17n]).slice(2)}`;
  assert.match(decodeRevert(str).text, /nope/);
  assert.match(decodeRevert(panic).text, /溢出/);
  assert.match(decodeRevert('0x').text, /没有给出原因/);
  assert.match(decodeRevert('0xdeadbeef').text, /0xdeadbeef/);
});
test('revert data is found wherever wallets and nodes put it', () => {
  const d = '0x11223344';
  for (const e of [{ data: d }, { cause: { data: d } }, { cause: { cause: { data: { data: d } } } }, { data: { originalError: { data: d } } }, { error: { data: d } }]) assert.equal(revertData(e), d);
  assert.equal(revertData({ data: 'Reverted' }), null);
  const loop = {}; loop.cause = loop;
  assert.equal(revertData(loop), null);
});
test('rejection, missing funds and network trouble are told apart', () => {
  assert.ok(isUserRejection({ code: 4001 }));
  assert.ok(isUserRejection({ cause: { message: 'MetaMask Tx Signature: User denied transaction signature.' } }));
  assert.equal(explain({ code: 4001, message: 'x' }).kind, 'rejected');
  assert.equal(explain({ message: 'insufficient funds for gas * price + value' }).kind, 'funds');
  assert.equal(explain(new Error('fetch failed')).kind, 'network');
  assert.equal(explain({ code: 3, message: 'execution reverted' }).kind, 'reverted');
});
