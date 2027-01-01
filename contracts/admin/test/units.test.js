import assert from 'node:assert/strict';
import test from 'node:test';
import { InputError, MAX_U64, REASONS, bytes32Text, durationText, formatDecimal, formatDuration, formatReason, formatTime, parseAddress, parseAddressList, parseDecimal, parseDuration, parseTime, reasonHash } from '../src/lib/units.js';
import { stringToHex } from 'viem';
import { A } from './fixtures.js';

test('decimals convert exactly in both directions, far beyond float precision', () => {
  for (const [text, dec, value] of [['0.1', 6, 100000n], ['1,234.5', 6, 1234500000n], ['123456789012345678.123456789012345678', 18, 123456789012345678123456789012345678n], ['0', 6, 0n], ['1.', 6, 1000000n], ['0.300', 2, 30n]]) {
    assert.equal(parseDecimal(text, dec), value);
    assert.equal(parseDecimal(formatDecimal(value, dec), dec), value);
  }
});
test('ambiguous or lossy numbers are refused', () => {
  for (const bad of ['', ' ', '-1', '+1', '1e6', '0x10', '1.2.3', '.5', 'abc', '1 000', 'NaN', 'Infinity']) assert.throws(() => parseDecimal(bad, 6), InputError, bad);
  assert.throws(() => parseDecimal('0.0000001', 6), /最多 6 位小数/);
  assert.throws(() => parseDecimal('1.5', 0), /整数/);
});
test('a shortened number never reads as zero', () => {
  assert.equal(formatDecimal(1n, 18, { max: 4 }), '<0.0001');
  assert.equal(formatDecimal(0n, 18, { max: 4 }), '0');
  assert.equal(formatDecimal(-1500000n, 6), '-1.5');
  assert.equal(formatDecimal(1234567n * 10n ** 6n, 6), '1,234,567');
});
test('durations', () => {
  for (const [t, v] of [['90', 90n], ['90s', 90n], ['30m', 1800n], ['1h 30m', 5400n], ['2d', 172800n], ['0', 0n]]) assert.equal(parseDuration(t), v);
  for (const bad of ['', '1x', '-5', '1h 30', '1.5h', 'h']) assert.throws(() => parseDuration(bad), InputError, bad);
  for (const v of [0n, 1n, 3600n, 5400n, 90061n]) assert.equal(parseDuration(durationText(v)), v);
  assert.equal(formatDuration(90061n), '1 天 1 小时 1 分 1 秒');
});
test('addresses: checksum, precompiles, duplicates, order', () => {
  const good = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
  assert.equal(parseAddress(good.toLowerCase()), good);
  assert.throws(() => parseAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92267'), InputError);
  assert.throws(() => parseAddress(good.replace('F6F4', 'f6F4')), /大小写/);
  for (const bad of ['0x0000000000000000000000000000000000000000', '0x0000000000000000000000000000000000000800', '0x12', 'vitalik.eth']) assert.throws(() => parseAddress(bad), InputError);
  assert.deepEqual(parseAddressList(`${A(9)}\n${A(2)}, ${A(5)}`), [A(2), A(5), A(9)]);
  assert.throws(() => parseAddressList(`${A(2)} ${A(2)}`), /重复/);
  assert.throws(() => parseAddressList('  '), InputError);
});
test('time and expiry', () => {
  assert.equal(formatTime(MAX_U64), '永久');
  const t = parseTime('2027-03-04T05:06');
  assert.equal(formatTime(t), '2027-03-04 05:06');
  for (const bad of ['', '2027-02-30T00:00', 'tomorrow']) assert.throws(() => parseTime(bad), InputError);
});
test('reasons are hashed, and known ones are shown by name', () => {
  for (const code of Object.keys(REASONS)) assert.match(formatReason(reasonHash(code)), new RegExp(code));
  assert.match(formatReason(reasonHash('case-7')), /^自定义原因/);
  assert.notEqual(BigInt(reasonHash('x')), 0n);
  assert.equal(bytes32Text(stringToHex('markupBps', { size: 32 })), 'markupBps');
});
