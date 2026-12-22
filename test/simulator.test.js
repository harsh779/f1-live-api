const test = require('node:test');
const assert = require('node:assert/strict');
const { originFor } = require('../src/config/endpoints');
const { isBetterResult, isFinal } = require('../src/f1timing/resultQuality');

const result = (count, session_status, shift = 0) => ({
  meta: { session_status },
  results: Array.from({ length: count }, (_, i) => ({ driver_number: String(((i + shift) % count) + 1), position: i + 1 })),
});

test('F1 origins can only be replaced by this machine', () => {
  assert.equal(originFor('F1_LIVE_ORIGIN', {}), 'https://livetiming.formula1.com');
  assert.equal(originFor('F1_LIVE_ORIGIN', { F1_LIVE_ORIGIN: 'http://127.0.0.1:4700/x' }), 'http://127.0.0.1:4700');
  assert.throws(() => originFor('F1_LIVE_ORIGIN', { F1_LIVE_ORIGIN: 'https://example.com' }), /only point at a simulator/);
});

test('a confirmed result beats an unconfirmed one, in either order', () => {
  const [final, running] = [result(22, 'Finalised'), result(22, 'Started', 3)];
  assert.equal(isBetterResult(final, running), true);
  assert.equal(isBetterResult(running, final), false);
  assert.equal(isBetterResult(result(22, 'Finalised', 1), final), true, 'a later correction still wins');
  assert.equal(isFinal(result(22)), true, 'files saved before the status existed stay usable');
});
