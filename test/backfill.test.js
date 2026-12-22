const test = require('node:test');
const assert = require('node:assert/strict');
const { useTempDataDir } = require('./helpers');

useTempDataDir();
const archive = require('../src/f1timing/archive');
const calendar = require('../src/data/calendarService');
const { SEASON } = require('../src/config/season');
const { backfillResults } = require('../src/f1timing/backfill');
const { loadResultsByType } = require('../src/f1timing/persistence');

test('a session is only backfilled after F1 has confirmed it', async () => {
  const start = `${SEASON}-01-04T13:00:00`;
  const RealDate = Date;
  global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [RealDate.parse(`${start}Z`) + 36e5])); } static now() { return RealDate.parse(`${start}Z`) + 36e5; } };
  try {
    calendar._setCalendar([{ slug: 'test', round: 1, name: 'Test Grand Prix', season: SEASON, hasSprint: false, sessions: { race: `${start}Z` } }]);
    let status = 'Started';
    const path = `${SEASON}/test/`;
    const files = {
      [`${SEASON}/Index.json`]: () => ({ Meetings: [{ Name: 'Test Grand Prix', Sessions: [{ Name: 'Race', StartDate: start, Path: path }] }] }),
      [`${path}SessionInfo.json`]: () => ({ Name: 'Race', Type: 'Race', StartDate: start, SessionStatus: status, Meeting: { Name: 'Test Grand Prix', Number: 1 } }),
      [`${path}TimingData.json`]: () => ({ Lines: { 1: { Position: '1', Sectors: [{}, {}, {}] }, 2: { Position: '2', Sectors: [{}, {}, {}] } } }),
    };
    archive._setTransport(async url => {
      const file = files[url.split('/static/')[1]];
      return file ? { status: 200, body: JSON.stringify(file()) } : { status: 404, body: '' };
    });
    await backfillResults();
    assert.equal(loadResultsByType('Race').length, 0);
    status = 'Finalised';
    await backfillResults();
    assert.equal(loadResultsByType('Race')[0].meta.session_status, 'Finalised');
  } finally {
    global.Date = RealDate;
  }
});
