const test = require('node:test');
const assert = require('node:assert/strict');
const { useTempDataDir } = require('./helpers');

useTempDataDir();
const archive = require('../src/f1timing/archive');
const { SEASON } = require('../src/config/season');
const calendar = require('../src/data/calendarService');

const KNOWN = ['australia', 'china', 'japan', 'miami', 'canada', 'monaco', 'barcelona-catalunya', 'austria', 'great-britain',
  'belgium', 'hungary', 'netherlands', 'italy', 'spain', 'azerbaijan', 'bahrain', 'singapore', 'united-states', 'mexico',
  'brazil', 'las-vegas', 'qatar', 'united-arab-emirates'];
const raceDate = i => new Date(Date.UTC(SEASON + 5, 0, 4 + i * 7, 13)).toISOString();

let slugs, broken, blank;
const page = (slug, i) => `<script type="application/ld+json">${JSON.stringify({
  name: `FORMULA 1 ${slug}`, location: { name: 'Somewhere', address: slug },
  subEvent: blank.has(slug) ? [] : [
    { name: `Qualifying - ${slug} Grand Prix`, startDate: new Date(Date.parse(raceDate(i)) - 864e5).toISOString() },
    { name: `Race - ${slug} Grand Prix`, startDate: raceDate(i) }],
})}</script>`;

test.before(() => {
  archive._setTransport(async () => ({ status: 401, body: '' }));
  global.fetch = async url => {
    const slug = String(url).split(`/racing/${SEASON}`)[1].slice(1);
    const ok = body => ({ ok: true, status: 200, text: async () => body });
    if (!slug) return ok(slugs.map(s => `<a href="/en/racing/${SEASON}/${s}">`).join(''));
    if (broken.has(slug)) return { ok: false, status: 503 };
    return ok(page(slug, KNOWN.concat('new-race').indexOf(slug)));
  };
});
test.beforeEach(() => { slugs = [...KNOWN]; broken = new Set(); blank = new Set(); calendar._setCalendar([]); });

const rounds = () => Object.fromEntries(calendar.getCalendar().map(r => [r.slug, r.round]));

test('one failed race page keeps that race and every round number', async () => {
  await calendar.refresh();
  const before = rounds();
  assert.equal(before['united-arab-emirates'], 23);
  broken.add('japan');
  await calendar.refresh();
  assert.deepEqual(rounds(), before);
});

test('a failed page with no last-good entry abandons the refresh', async () => {
  broken.add('japan');
  await assert.rejects(calendar.refresh(), /japan could not be read/);
  assert.deepEqual(calendar.getCalendar(), []);
});

test('a race with no published schedule is reported, not silently dropped', async () => {
  slugs.push('new-race'); blank.add('new-race');
  await calendar.refresh();
  assert.equal(calendar.getCalendar().length, 23);
  assert.deepEqual(calendar.getOmitted(), ['new-race']);
});

test('a race already run stays when F1 unlinks its page', async () => {
  await calendar.refresh();
  const races = calendar.getCalendar();
  races[0].sessions = { race: '2020-01-01T00:00:00.000Z' };
  calendar._setCalendar(races);
  slugs.shift();
  await calendar.refresh();
  assert.equal(calendar.getCalendar()[0].slug, 'australia');
  assert.equal(calendar.getCalendar().length, 23);
});

test('every race of the season has circuit facts, coordinates and a flag', async () => {
  await calendar.refresh();
  for (const race of calendar.getCalendar()) {
    assert.ok(race.track?.length_km, `${race.slug} track`);
    assert.ok(Number.isFinite(race.lat) && Number.isFinite(race.lon), `${race.slug} coordinates`);
    assert.match(race.country_code, /^[a-z]{2}$/, `${race.slug} country_code`);
    assert.equal(race.season, SEASON);
  }
  const bySlug = Object.fromEntries(calendar.getCalendar().map(r => [r.slug, r]));
  assert.equal(bySlug.miami.country, 'United States');
  assert.equal(bySlug.brazil.track.length_km, 4.309);
  assert.equal(bySlug.spain.city, 'Madrid');
});

test('live session info sets the F1 meeting number and survives a page refresh', async () => {
  await calendar.refresh();
  calendar.applySessionInfo({ Name: 'Race', Type: 'Race', StartDate: raceDate(3), GmtOffset: '00:00:00', Meeting: { Number: 6, Name: 'Renamed', Key: 9 } });
  await calendar.refresh();
  assert.equal(calendar.findRaceBySlug('miami').apiRound, 6);
  assert.equal(calendar.findRaceBySlug('miami').round, 4);
});

test('a date outside every weekend matches no race', async () => {
  await calendar.refresh();
  assert.equal(calendar.findRaceByDate(raceDate(3)).slug, 'miami');
  assert.equal(calendar.findRaceByDate('2001-01-01T00:00:00'), null);
});

test('the last race of the old season never changes the new calendar', () => {
  const race = { slug: 'united-arab-emirates', round: 1, name: 'Abu Dhabi Grand Prix', season: SEASON, sessions: { race: `${SEASON}-12-12T13:00:00.000Z` } };
  calendar._setCalendar([race]);
  const live = StartDate => ({ Meeting: { Name: 'Abu Dhabi Grand Prix', Number: 1 }, Name: 'Race', Type: 'Race', StartDate, GmtOffset: '04:00:00' });
  assert.equal(calendar.applySessionInfo(live(`${SEASON - 1}-12-06T17:00:00`)), false);
  assert.equal(calendar.getCalendar()[0].sessions.race, race.sessions.race);
  assert.equal(calendar.applySessionInfo(live(`${SEASON}-12-12T18:00:00`)), true, 'a changed start time of this race is taken over');
  assert.equal(calendar.getCalendar()[0].sessions.race, `${SEASON}-12-12T14:00:00.000Z`);
});

test('a page that lists only part of a weekend never replaces known times', async () => {
  await calendar.refresh();
  const before = calendar.getCalendar().find(race => race.slug === 'china').sessions;
  const real = global.fetch;
  global.fetch = async url => (String(url).endsWith('/china')
    ? { ok: true, status: 200, text: async () => `<script type="application/ld+json">${JSON.stringify({ name: 'x', subEvent: [{ name: 'Race - Chinese Grand Prix', startDate: before.race }] })}</script>` }
    : real(url));
  try { await calendar.refresh(); } finally { global.fetch = real; }
  assert.deepEqual(calendar.getCalendar().find(race => race.slug === 'china').sessions, before);
});

test('without a saved copy, a partial page leaves out that race and nothing else', async () => {
  const real = global.fetch;
  global.fetch = async url => (String(url).endsWith('/china')
    ? { ok: true, status: 200, text: async () => `<script type="application/ld+json">${JSON.stringify({ name: 'x', subEvent: [{ name: 'Race - Chinese Grand Prix', startDate: raceDate(1) }] })}</script>` }
    : real(url));
  try { await calendar.refresh(); } finally { global.fetch = real; }
  assert.equal(calendar.getCalendar().length, 22);
  assert.deepEqual(calendar.getOmitted(), ['china']);
});

test('a session that F1 postponed keeps its new time while the feed still shows the old one', () => {
  const old = `${SEASON}-07-03T14:00:00.000Z`; const moved = `${SEASON}-07-04T09:00:00.000Z`;
  calendar._setCalendar([{ slug: 'x', round: 1, name: 'X Grand Prix', season: SEASON, sessions: { qualifying: moved, race: `${SEASON}-07-04T14:00:00.000Z` } }]);
  const live = SessionStatus => ({ Meeting: { Name: 'X Grand Prix' }, Name: 'Qualifying', Type: 'Qualifying', StartDate: `${SEASON}-07-03T14:00:00`, GmtOffset: '00:00:00', SessionStatus });
  calendar.applySessionInfo(live('Inactive'));
  assert.equal(calendar.getCalendar()[0].sessions.qualifying, moved);
  calendar.applySessionInfo(live('Started'));
  assert.equal(calendar.getCalendar()[0].sessions.qualifying, old, 'a running session is always right');
});
