const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { useTempDataDir, sessionInfo, timing, driverList, readJSON } = require('./helpers');

const dir = useTempDataDir();
fs.writeFileSync(path.join(dir, 'last_state.json'), JSON.stringify({ session: { Key: 1 }, last_update: 'x' }));
const state = require('../src/f1timing/state');
const { handleFrames } = require('../src/f1timing/client');
const RACE_FILE = path.join(dir, 'results', '2026_R23_Race.json');

test.beforeEach(() => { state.reset(); fs.rmSync(RACE_FILE, { force: true }); });

test('loading the module does not restore state; restore() does', () => {
  assert.deepEqual(state.sessionInfo, {});
  state.restore();
  assert.equal(state.sessionInfo.Key, 1);
});

test('a restart after the race stores the full result whatever order topics arrive in', () => {
  const orders = [['SessionInfo', 'TimingData', 'DriverList'], ['TimingData', 'DriverList', 'SessionInfo']];
  const data = { SessionInfo: sessionInfo(), TimingData: timing(22), DriverList: driverList(22) };
  for (const order of orders) {
    state.reset();
    fs.rmSync(RACE_FILE, { force: true });
    state.applySnapshot(Object.fromEntries(order.map(t => [t, data[t]])));
    const saved = readJSON(RACE_FILE);
    assert.equal(saved.results.length, 22);
    assert.equal(saved.drivers['1'].name, 'Driver 1');
  }
});

test('a finished session with no timing yet is not stored empty, and is stored once timing arrives', () => {
  state.applySnapshot({ SessionInfo: sessionInfo(), DriverList: driverList(22) });
  assert.equal(fs.existsSync(RACE_FILE), false);
  state.applyUpdate('TimingData', timing(22));
  assert.equal(readJSON(RACE_FILE).results.length, 22);
});

test('a live capture records the archive path so telemetry can be found later', () => {
  state.applySnapshot({ SessionInfo: sessionInfo(), TimingData: timing(22) });
  assert.equal(readJSON(RACE_FILE).meta.archive_path, '2026/2026-12-06_Abu_Dhabi_Grand_Prix/2026-12-06_Race/');
});

test('reconnecting does not duplicate race control or radio messages', () => {
  const snapshot = {
    RaceControlMessages: { Messages: [{ Message: 'GREEN' }, { Message: 'YELLOW' }] },
    TeamRadio: { Captures: [{ Path: 'a.mp3' }] },
  };
  for (let i = 0; i < 3; i++) state.applySnapshot(snapshot);
  state.applyUpdate('RaceControlMessages', { Messages: { 2: { Message: 'CLEAR' } } });
  state.applyUpdate('TeamRadio', { Captures: { 1: { Path: 'b.mp3' } } });
  assert.deepEqual(state.raceControl.Messages.map(m => m.Message), ['GREEN', 'YELLOW', 'CLEAR']);
  assert.deepEqual(state.teamRadio.Captures.map(c => c.Path), ['a.mp3', 'b.mp3']);
});

test('a new session in a snapshot clears the old leaderboard but keeps its own timing', () => {
  state.applySnapshot({ SessionInfo: sessionInfo({ Key: 1, SessionStatus: 'Started' }), TimingData: timing(22) });
  state.applySnapshot({ TimingData: timing(3), SessionInfo: sessionInfo({ Key: 2, SessionStatus: 'Started' }) });
  assert.equal(Object.keys(state.timingData.Lines).length, 3);
  state.applyUpdate('SessionInfo', { Key: 3, SessionStatus: 'Inactive' });
  assert.deepEqual(state.timingData, {});
});

test('a tyre survives an ordinary lap update end to end through the feed client', () => {
  const frame = m => JSON.stringify(m) + '\x1e';
  handleFrames(frame({ type: 3, invocationId: '0', result: { TimingAppData: { Lines: { 44: { Stints: [{ Compound: 'SOFT', TotalLaps: 4 }] } } } } }));
  handleFrames(frame({ type: 1, target: 'feed', arguments: ['TimingAppData', { Lines: { 44: { Stints: { 0: { TotalLaps: 5 } } } } }] }));
  assert.deepEqual(state.timingAppData.Lines['44'].Stints, [{ Compound: 'SOFT', TotalLaps: 5 }]);
});

const rows = (order, laps = 10) => ({ Lines: Object.fromEntries(order.map((num, i) => [num, { Position: String(i + 1), NumberOfLaps: laps }])) });

test('a correction after the final result is confirmed with a snapshot, whatever arrives in between', () => {
  const { loadResult } = require('../src/f1timing/persistence');
  state.reset();
  let filename; let asked = 0;
  state.once('session:saved', event => { filename = event.filename; });
  const realTimeout = global.setTimeout;
  const fire = change => { // run the short wait at once
    global.setTimeout = work => { work(); return { unref() {} }; };
    try { change(); } finally { global.setTimeout = realTimeout; }
  };
  const count = () => { asked += 1; };
  state.on('snapshot:wanted', count);
  const info = sessionInfo({ Key: 501, StartDate: '2026-07-05T15:00:00' });
  const snapshot = TimingData => ({ SessionInfo: info, TimingData, DriverList: driverList(3) });
  state._schedulePersist = () => {};
  state.applySnapshot({ ...snapshot(rows(['1', '2', '3'])), TimingAppData: { Lines: { 1: { GridPos: '3' }, 2: { GridPos: '0' } } } });
  const order = () => loadResult(filename).results.map(r => r.driver_number).join();
  assert.equal(order(), '1,2,3');
  assert.deepEqual(loadResult(filename).results.map(r => r.grid), [3, 0, undefined]);

  // The next session's timing without a lap count, before its SessionInfo.
  fire(() => state.applyUpdate('TimingData', { Lines: { 3: { Position: '1' }, 1: { Position: '3' } } }));
  assert.equal(asked, 1);
  assert.equal(order(), '1,2,3', 'an update alone changes nothing');
  state.applySnapshot(snapshot(rows(['3', '2', '1'], 0)));
  assert.equal(order(), '1,2,3', 'fewer laps are another session');

  // A real penalty, together with a corrected lap count.
  state.applySnapshot(snapshot(rows(['2', '1', '3'], 11)));
  assert.equal(order(), '2,1,3');
  delete state._schedulePersist;
  state.off('snapshot:wanted', count);
});

test('a new session asks for a full snapshot, a snapshot itself does not', () => {
  state.reset();
  let asked = 0;
  const count = () => { asked += 1; };
  state.on('snapshot:wanted', count);
  state.applySnapshot({ SessionInfo: sessionInfo({ Key: 601 }) });
  state.applySnapshot({ SessionInfo: sessionInfo({ Key: 602 }) });
  assert.equal(asked, 0);
  state.applyUpdate('SessionInfo', sessionInfo({ Key: 603 }));
  assert.equal(asked, 1);
  state.off('snapshot:wanted', count);
});
