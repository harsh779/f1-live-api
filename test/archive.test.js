const test = require('node:test');
const assert = require('node:assert/strict');
const archive = require('../src/f1timing/archive');
const { BoundedCache } = require('../src/f1timing/cache');

test('a refusal is recorded and the archive is not asked again at once', async () => {
  let calls = 0;
  archive._setTransport(async () => { calls++; return { status: 401, body: '' }; });
  await assert.rejects(archive.fetchJSON('2026/Index.json', { caller: 'a' }), { name: 'ArchiveUnavailableError', status: 503 });
  await assert.rejects(archive.fetchJSON('2026/Index.json', { caller: 'a' }), /next attempt after/);
  assert.equal(calls, 1);
  const health = archive.getHealth();
  assert.equal(health.available, false);
  assert.match(health.last_error, /HTTP 401/);
  assert.ok(health.checked_at);
});

test('a missing session file is not mistaken for a refusal', async () => {
  archive._setTransport(async () => ({ status: 403, body: '' }));
  await assert.rejects(archive.fetchJSON('2026/x/LapCount.json'), { name: 'Error' });
  assert.equal(archive.getHealth().available, null);
});

test('success clears the refusal and a byte order mark is removed', async () => {
  archive._setTransport(async () => ({ status: 200, body: '\uFEFF{"ok":1}' }));
  assert.deepEqual(await archive.fetchJSON('Index.json'), { ok: 1 });
  assert.equal(archive.getHealth().available, true);
});

test('the cache is bounded and drops the least recently used entry', () => {
  const cache = new BoundedCache({ max: 2, ttlMs: 1000 });
  cache.set('a', 1); cache.set('b', 2); cache.get('a'); cache.set('c', 3);
  assert.deepEqual([cache.size, cache.get('a'), cache.get('b'), cache.get('c')], [2, 1, null, 3]);
});
