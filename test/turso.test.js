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

test('writes stay in order, repeat until they succeed, and the newest value wins', async () => {
  const { createWriteQueue } = require('../src/f1timing/writeQueue');
  const queue = createWriteQueue({ firstRetryMs: 5, log: { warn() {} } });
  const done = [];
  let refuse = 2;
  const write = (label, ms) => async () => {
    await new Promise(resolve => setTimeout(resolve, ms));
    if (label === 'final' && refuse-- > 0) throw new Error('offline');
    done.push(label);
  };
  queue.add('race', write('provisional', 30)); // slow
  queue.add('race', write('replaced', 0));
  queue.add('race', write('final', 0)); // fast, and refused twice
  queue.add('sprint', write('sprint', 0));
  await queue.flush();
  assert.deepEqual(done, ['provisional', 'final', 'sprint']);
  assert.equal(queue.size(), 0);
});

test('a better local copy is sent to the database at startup', async () => {
  await db.execute('DELETE FROM f1_session_results');
  fs.writeFileSync(onDisk, JSON.stringify(build(22)));
  assert.equal(await p.rehydrateFromTurso(), true);
  await p.flushWrites();
  assert.equal((await stored()).results.length, 22);
});

test('a flush keeps the process alive until a refused write is stored', () => {
  const { spawnSync } = require('child_process');
  const script = `const { createWriteQueue } = require('./src/f1timing/writeQueue');
    const queue = createWriteQueue({ firstRetryMs: 5, log: { warn() {} } }); let refuse = 3;
    queue.add('race', async () => { if (refuse-- > 0) throw new Error('offline'); });
    queue.flush().then(() => console.log('stored'));`;
  const { stdout } = spawnSync(process.execPath, ['-e', script], { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.equal(stdout.trim(), 'stored');
});

test('live state goes to the database at most every five minutes, and always when stopping', async () => {
  const stored = async () => JSON.parse((await db.execute("SELECT value FROM f1_kv_store WHERE key = 'last_state'")).rows[0].value).n;
  await p.saveLastState({ n: 1 }, { final: true });
  await p.saveLastState({ n: 2 });
  assert.equal(await stored(), 1);
  assert.equal(p.loadLastState().n, 2);
  await p.saveLastState({ n: 3 }, { final: true });
  assert.equal(await stored(), 3);
});
