import assert from 'node:assert';
import test from 'node:test';

import { correctRsdtFlag } from './11_rsdt_flags.js';

await test('correctRsdtFlag sets rsdt to 1 when actual data exists but flag was omitted', () => {
  const result = correctRsdtFlag(true, undefined);
  assert.deepStrictEqual(result, { rsdt: 1, correction: 'set_1' });
});

await test('correctRsdtFlag clears rsdt when actual data is missing but flag was 1', () => {
  const result = correctRsdtFlag(false, 1);
  assert.deepStrictEqual(result, { rsdt: undefined, correction: 'remove' });
});

await test('correctRsdtFlag keeps rsdt 1 when actual data exists and flag was already 1', () => {
  const result = correctRsdtFlag(true, 1);
  assert.deepStrictEqual(result, { rsdt: 1, correction: undefined });
});

await test('correctRsdtFlag keeps rsdt undefined when actual data is missing and flag was already undefined', () => {
  const result = correctRsdtFlag(false, undefined);
  assert.deepStrictEqual(result, { rsdt: undefined, correction: undefined });
});

await test('correctRsdtFlag keeps rsdt 2 (mixed) when actual data exists', () => {
  const result = correctRsdtFlag(true, 2);
  assert.deepStrictEqual(result, { rsdt: 2, correction: undefined });
});

await test('correctRsdtFlag clears rsdt 2 (mixed) when actual data is missing', () => {
  const result = correctRsdtFlag(false, 2);
  assert.deepStrictEqual(result, { rsdt: undefined, correction: 'remove' });
});
