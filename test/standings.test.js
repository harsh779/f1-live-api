const test = require('node:test');
const assert = require('node:assert/strict');
const { useTempDataDir, sessionInfo, timing, driverList } = require('./helpers');

useTempDataDir();
const p = require('../src/f1timing/persistence');
const state = require('../src/f1timing/state');
const { calculateLocalFallbackDriverStandings, calculateLocalFallbackConstructorStandings } = require('../src/routes/standings');

test('the local fallback gives race points only, with no fastest lap point', () => {
  p.saveSessionResult({
    sessionInfo: sessionInfo(), timingData: timing(22), driverList: driverList(22),
    timingStats: { Lines: { 1: { PersonalBestLapTime: { Value: '1:20', Position: 1, Lap: 9 } } } },
  });
  state.driverList = driverList(22);
  const [first, second] = calculateLocalFallbackDriverStandings();
  assert.deepEqual([first.points, first.wins, second.points], [25, 1, 18]);
  assert.equal(calculateLocalFallbackConstructorStandings()[0].points, 101);
});
