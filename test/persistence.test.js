const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { useTempDataDir, sessionInfo, timing, driverList, readJSON } = require('./helpers');

const dir = useTempDataDir();
const results = path.join(dir, 'results');
const p = require('../src/f1timing/persistence');
const source = (count, info = {}, over) => ({ sessionInfo: sessionInfo(info), timingData: timing(count, over), driverList: driverList(count) });
const RACE = path.join(results, '2026_R23_Race.json');

test.beforeEach(() => { for (const f of fs.readdirSync(results)) fs.rmSync(path.join(results, f)); });

test('an empty classification is never written', () => {
  assert.equal(p.saveSessionResult(source(0)).filename, null);
  assert.deepEqual(fs.readdirSync(results), []);
});

test('a partial result cannot replace a fuller one, and an empty one cannot erase it', () => {
  p.saveSessionResult(source(22));
  assert.equal(p.saveSessionResult(source(10)).saved, false);
  p.saveSessionResult(source(0));
  assert.equal(readJSON(RACE).results.length, 22);
});

test('a corrected order replaces the earlier one', () => {
  p.saveSessionResult(source(22));
  const swapped = p.saveSessionResult(source(22, {}, n => ({ Position: String(n === 1 ? 2 : n === 2 ? 1 : n) })));
  assert.equal(swapped.saved, true);
  assert.equal(readJSON(RACE).results[0].driver_number, '2');
});

test('the same order with less detail does not replace the detailed copy', () => {
  p.saveSessionResult(source(22, {}, () => ({ BestLapTime: { Value: '1:20.000' } })));
  assert.equal(p.saveSessionResult(source(22)).saved, false);
  assert.equal(readJSON(RACE).results[0].best_lap_time, '1:20.000');
});

test('two events that share an F1 meeting number do not overwrite each other', () => {
  p.saveSessionResult(source(22));
  p.saveSessionResult(source(22, { StartDate: '2026-10-04T17:00:00', Meeting: { Number: 23, Name: 'Bahrain Grand Prix' } }));
  assert.deepEqual(fs.readdirSync(results).sort(), ['2026_R23_Bahrain_Grand_Prix_Race.json', '2026_R23_Race.json']);
});

test('no temporary files are left behind', () => {
  p.saveSessionResult(source(22));
  p.saveLastState({ a: 1 });
  assert.deepEqual(fs.readdirSync(dir).filter(f => f.endsWith('.tmp')), []);
  assert.deepEqual(p.loadLastState(), { a: 1 });
});

test('results are listed per season and duplicates are collapsed', () => {
  p.saveSessionResult(source(22));
  p.saveSessionResult(source(22, { StartDate: '2027-12-05T17:00:00' }));
  fs.copyFileSync(RACE, path.join(results, '2026_R16_Race.json'));
  assert.equal(p.listResults(2026).length, 2);
  assert.equal(p.listResults(2027).length, 1);
  assert.equal(p.loadResultsByType('Race', 2026).length, 1);
});
