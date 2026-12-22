const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { EventEmitter } = require('events');
const { execFileSync } = require('child_process');
const { createClient } = require('@libsql/client');
const { createRecorder, createRecordingStore } = require('../src/f1timing/recorder');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f1-recorder-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const quiet = { log() {}, warn() {} };
const deflate = value => zlib.deflateRawSync(JSON.stringify(value)).toString('base64');
const feed = (topic, data) => JSON.stringify({ type: 1, target: 'feed', arguments: [topic, data, ''] });
const info = (status, Key = 1) => ({ Key, Name: 'Practice 1', Type: 'Practice', StartDate: '2027-03-12T14:30:00', GmtOffset: '03:00:00', SessionStatus: status, Meeting: { Number: 1, Name: 'Bahrain Grand Prix', Circuit: { ShortName: 'Sakhir' } } });

function setUp(options = {}) {
  const db = createClient({ url: `file:${path.join(dir, `${Math.random()}.db`)}` });
  const store = createRecordingStore(() => db, options);
  const state = Object.assign(new EventEmitter(), { connected: true, sessionInfo: info('Inactive') });
  const clock = { now: Date.UTC(2027, 2, 12, 11, 30) };
  const recorder = createRecorder({ state, store, now: () => clock.now, log: quiet, ...options });
  return { store, state, clock, recorder };
}

test('a session is recorded from its start, without most of the telemetry, and can be replayed', async () => {
  const { store, state, clock, recorder } = setUp();
  await store.init();
  recorder.frame(feed('Heartbeat', {})); await recorder.tick();
  assert.equal(recorder.active, null, 'nothing is recorded before a session starts');

  let wanted = 0; state.on('snapshot:wanted', () => { wanted += 1; });
  state.sessionInfo = info('Started'); await recorder.tick();
  assert.equal(recorder.active, '2027-03-12_Bahrain_Grand_Prix_Practice_1');
  assert.equal(wanted, 1);
  const lines = Object.fromEntries(Array.from({ length: 22 }, (_, i) => [String(i + 1), { Position: String(i + 1), RacingNumber: String(i + 1), NumberOfLaps: 20, BestLapTime: { Value: `1:3${i % 10}.000` } }]));
  recorder.frame(JSON.stringify({ type: 3, invocationId: '1', result: { SessionInfo: info('Started'), TimingData: { Lines: lines }, DriverList: Object.fromEntries(Object.keys(lines).map(num => [num, { Tla: `D${num}`, FullName: `Driver ${num}` }])) } }));
  recorder.frame(JSON.stringify({ type: 6 }));
  for (let i = 0; i < 80; i += 1) recorder.frame(feed('CarData.z', deflate({ Entries: [] })));
  clock.now += 6 * 60_000; await recorder.tick(); // first part stored
  recorder.frame(feed('TimingData', { Lines: { 1: { Position: '2' }, 2: { Position: '1' } } }));
  recorder.frame(feed('SessionInfo', { SessionStatus: 'Finalised' }));
  state.sessionInfo = info('Finalised'); await recorder.tick();
  assert.ok(recorder.active, 'corrections after the end still belong to the session');
  clock.now += 21 * 60_000; await recorder.tick();
  assert.equal(recorder.active, null);

  const [entry] = await store.list();
  assert.equal(entry.parts, 2);
  const body = await store.read(entry.session);
  const kept = zlib.gunzipSync(body).toString().split('\n').filter(Boolean).map(line => JSON.parse(line).frame);
  assert.equal(kept.filter(frame => frame.includes('CarData.z')).length, 2);
  assert.equal(kept.some(frame => frame.includes('"type":6')), false);

  const file = path.join(dir, 'recording.ndjson.gz');
  fs.writeFileSync(file, body);
  const output = execFileSync(process.execPath, ['tools/replay.js', file], { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  const report = JSON.parse(output.slice(output.indexOf('{\n')));
  assert.deepEqual(report.order.slice(0, 3), ['2', '1', '3']);
  assert.deepEqual([report.drivers, report.problems, report.saved.length > 0], [22, [], true]);
});

test('a recording has a size limit, and only the newest sessions are kept', async () => {
  const { store, state, clock, recorder } = setUp({ keep: 2, maxBytes: 2000, partBytes: 1 });
  await store.init();
  for (let key = 1; key <= 4; key += 1) {
    state.sessionInfo = { ...info('Started', key), StartDate: `2027-03-1${key}T10:00:00` };
    await recorder.tick();
    for (let i = 0; i < 20; i += 1) { recorder.frame(feed('RaceControlMessages', require('crypto').randomBytes(300).toString('hex'))); clock.now += 1000; await recorder.tick(); }
  }
  await recorder.end();
  const list = await store.list();
  assert.deepEqual(list.map(item => item.session.slice(0, 10)), ['2027-03-14', '2027-03-13']);
  assert.ok(list.every(item => item.bytes <= 2000 && item.bytes > 0));
});

test('without a database nothing fails', async () => {
  const store = createRecordingStore(() => null);
  await store.init(); await store.save('x', 1, Buffer.from('x')); await store.prune();
  assert.deepEqual(await store.list(), []);
  assert.equal(await store.read('x'), null);
});
