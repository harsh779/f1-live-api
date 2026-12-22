const test = require('node:test');
const assert = require('node:assert/strict');
const { useTempDataDir, sessionInfo, timing, driverList } = require('./helpers');

useTempDataDir();
process.env.NODE_ENV = 'test';
process.env.API_KEYS = 'app-key';
process.env.API_KEY_RATE_LIMIT = '150';
process.env.TRUST_PROXY = '1';

const p = require('../src/f1timing/persistence');
const archive = require('../src/f1timing/archive');
const calendarService = require('../src/data/calendarService');
const app = require('../src/app');

let server, base;
const get = (path, headers = { 'x-api-key': 'app-key' }) => fetch(base + path, { headers });
const race = (slug, round, date) => ({ slug, round, season: 2026, name: `${slug} Grand Prix`, sessions: { race: date } });
const save = (count, date, number, name, session = 'Race') => p.saveSessionResult({
  sessionInfo: sessionInfo({ Name: session, StartDate: date, Meeting: { Number: number, Name: name } }),
  timingData: timing(count), driverList: driverList(count),
});

test.before(async () => {
  calendarService._setCalendar([race('miami', 4, '2026-05-03T17:00:00Z'), race('canada', 5, '2026-05-24T20:00:00Z')]);
  save(22, '2026-05-03T13:00:00', 6, 'Miami Grand Prix');
  save(20, '2026-05-03T13:00:00', 4, 'Miami Grand Prix');
  save(22, '2026-05-02T16:00:00', 6, 'Miami Grand Prix', 'Qualifying');
  save(22, '2027-05-02T13:00:00', 6, 'Miami Grand Prix');
  archive._setTransport(async () => ({ status: 401, body: '' }));
  await new Promise(resolve => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('a race is found by slug even though F1 numbers it differently', async () => {
  const body = await (await get('/results/race/miami')).json();
  assert.deepEqual([body.season, body.slug, body.round, body.name], [2026, 'miami', 4, 'miami Grand Prix']);
  assert.deepEqual(body.sessions.map(s => s.meta.session_name), ['Qualifying', 'Race']);
  const result = body.sessions[1];
  assert.equal(result.results.length, 22, 'the fuller of two copies');
  assert.deepEqual([result.meta.season, result.meta.slug, result.meta.race_round, result.meta.round], [2026, 'miami', 4, 6]);
});

test('a race with no results returns none, never another race', async () => {
  const body = await (await get('/results/race/canada')).json();
  assert.deepEqual(body.sessions, []);
  assert.equal((await get('/results/race/atlantis')).status, 404);
});

test('an empty calendar is reported as not ready, not as an answer', async () => {
  const before = calendarService.getCalendar();
  calendarService._setCalendar([]);
  try {
    for (const path of ['/calendar', '/calendar/next', '/calendar/current', '/calendar/1']) {
      const response = await fetch(base + path, { headers: { 'x-api-key': 'app-key' } });
      assert.equal(response.status, 503, path);
      assert.equal(response.headers.get('retry-after'), '10');
    }
  } finally {
    calendarService._setCalendar(before);
  }
});

test('results are limited to one season', async () => {
  const seasons = async q => (await (await get('/results' + q)).json()).map(r => r.season);
  assert.deepEqual(new Set(await seasons('')), new Set([2026]));
  assert.deepEqual(await seasons('?season=2027'), [2027]);
  assert.equal((await (await get('/results/round/6')).json()).every(r => r.meta.season === 2026), true);
  assert.equal((await get('/results?season=abc')).status, 400);
});

test('keys are enforced', async () => {
  assert.equal((await get('/status', {})).status, 401);
  assert.equal((await get('/status', { 'x-api-key': 'wrong' })).status, 403);
  assert.equal((await fetch(base + '/calendar/refresh', { method: 'POST' })).status, 401);
});

test('an app with a key has its own allowance and visitors are counted separately', async () => {
  const count = async headers => {
    const codes = [];
    for (let i = 0; i < 160; i++) codes.push((await get('/track', headers)).status);
    return codes.filter(c => c === 429).length;
  };
  assert.equal(await count({ 'x-forwarded-for': '10.0.0.1' }), 60, 'anonymous limit is 100');
  assert.ok(await count({ 'x-api-key': 'app-key' }) <= 40, 'key limit is 150');
  assert.equal((await get('/track', { 'x-forwarded-for': '10.0.0.2' })).status, 401, 'another visitor is not limited');
});
