import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sinceFromEnv, monthsFrom, pagesFromEnv } from './since.mjs';

test('sinceFromEnv: 未指定は null、書式違反は失敗', () => {
  assert.equal(sinceFromEnv({}), null);
  assert.equal(sinceFromEnv({ COLLECT_SINCE: '' }), null);
  assert.equal(sinceFromEnv({ COLLECT_SINCE: '2026-01-01' }), '2026-01-01');
  assert.throws(() => sinceFromEnv({ COLLECT_SINCE: '2026/01/01' }), /YYYY-MM-DD/);
  assert.throws(() => sinceFromEnv({ COLLECT_SINCE: '2026-13-40' }), /YYYY-MM-DD/);
});

test('monthsFrom: since の月から today の月まで（年またぎ）', () => {
  assert.deepEqual(monthsFrom('2025-11-15', '2026-02-03'), ['202511', '202512', '202601', '202602']);
  assert.deepEqual(monthsFrom('2026-01-01', '2026-01-20'), ['202601']);
});

test('monthsFrom: ahead で先の月も含む', () => {
  assert.deepEqual(monthsFrom('2026-11-01', '2026-12-08', 2), ['202611', '202612', '202701', '202702']);
});

test('monthsFrom: since が today より先なら today の月から', () => {
  assert.deepEqual(monthsFrom('2027-05-01', '2026-12-08', 1), ['202612', '202701']);
});

test('pagesFromEnv: 未指定・不正は 1', () => {
  assert.equal(pagesFromEnv('X', {}), 1);
  assert.equal(pagesFromEnv('X', { X: 'abc' }), 1);
  assert.equal(pagesFromEnv('X', { X: '0' }), 1);
  assert.equal(pagesFromEnv('X', { X: '11' }), 11);
});
