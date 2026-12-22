const test = require('node:test');
const assert = require('node:assert/strict');
const { deepMerge, toList } = require('../src/f1timing/merge');

test('an index-keyed patch changes one list element and keeps the rest', () => {
  assert.deepEqual(
    deepMerge({ Stints: [{ Compound: 'SOFT', TotalLaps: 4 }] }, { Stints: { 0: { TotalLaps: 5 } } }),
    { Stints: [{ Compound: 'SOFT', TotalLaps: 5 }] });
  assert.deepEqual(
    deepMerge({ Sectors: [{ Value: '28.1' }, { Value: '33.2' }, { Value: '25.0' }] }, { Sectors: { 1: { Value: '32.9' } } }),
    { Sectors: [{ Value: '28.1' }, { Value: '32.9' }, { Value: '25.0' }] });
});

test('an index-keyed patch can append a new element', () => {
  const merged = deepMerge([{ Compound: 'SOFT' }], { 1: { Compound: 'HARD' } });
  assert.deepEqual(merged, [{ Compound: 'SOFT' }, { Compound: 'HARD' }]);
});

test('a whole array replaces the previous list', () => {
  assert.deepEqual(deepMerge({ L: [1, 2, 3] }, { L: [9] }), { L: [9] });
});

test('merging never mutates the previous state', () => {
  const before = { L: [{ a: 1 }] };
  deepMerge(before, { L: { 0: { a: 2 } } });
  assert.deepEqual(before, { L: [{ a: 1 }] });
});

test('non-element markers do not corrupt a list', () => {
  assert.deepEqual(deepMerge([1, 2], { _kf: true, 0: 5 }), [5, 2]);
});

test('toList reads arrays, sparse arrays and index-keyed objects', () => {
  const sparse = []; sparse[2] = 'c';
  assert.deepEqual(toList(sparse), ['c']);
  assert.deepEqual(toList({ 0: 'a', 1: 'b', _kf: true }), ['a', 'b']);
  assert.deepEqual(toList(undefined), []);
});
