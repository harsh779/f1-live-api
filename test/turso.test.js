const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { useTempDataDir, sessionInfo, timing, driverList, readJSON } = require('./helpers');

// A local file stands in for the remote database; the client library is the same.
const dir = useTempDataDir();
process.env.TURSO_DATABASE_URL = `file:${path.join(dir, 'turso.db')}`;
process.env.TURSO_AUTH_TOKEN = 'unused-for-a-local-file';
const p = require('../src/f1timing/persistence');
const { createClient } = require('@libsql/client');
const db = createClient({ url: process.env.TURSO_DATABASE_URL });

const FILE = '2026_R23_Race.json';
const onDisk = path.join(dir, 'results', FILE);
const build = count => p.buildSessionResult({ sessionInfo: sessionInfo(), timingData: timing(count), driverList: driverList(count) });
const store = async result => db.execute({ sql: 'INSERT OR REPLACE INTO f1_session_results (filename, data) VALUES (?, ?)', args: [FILE, JSON.stringify(result)] });
const stored = async () => JSON.parse((await db.execute('SELECT data FROM f1_session_results')).rows[0].data);
const settle = () => new Promise(r => setTimeout(r, 150));

test('rehydration restores a missing file and repairs a poorer one', async () => {
  await p.initTurso();
  await store(build(22));
  await p.rehydrateFromTurso();
  assert.equal(readJSON(onDisk).results.length, 22);

  fs.writeFileSync(onDisk, JSON.stringify(build(5)));
  await p.rehydrateFromTurso();
  assert.equal(readJSON(onDisk).results.length, 22);
});

test('a fresh container cannot overwrite the fuller database copy', async () => {
  await store(build(22));
  fs.rmSync(onDisk, { force: true });
  p.saveSessionResult({ sessionInfo: sessionInfo(), timingData: timing(8), driverList: driverList(8) });
  await settle();
  assert.equal((await stored()).results.length, 22);
  assert.equal(readJSON(onDisk).results.length, 22, 'the better copy is brought back to disk');
});

test('an accepted result is mirrored', async () => {
  await store(build(8));
  fs.rmSync(onDisk, { force: true });
  p.saveSessionResult({ sessionInfo: sessionInfo(), timingData: timing(22), driverList: driverList(22) });
  await settle();
  assert.equal((await stored()).results.length, 22);
});
