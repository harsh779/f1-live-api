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
