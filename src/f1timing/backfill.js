/** Fetches finished sessions that were not captured live, or were captured without detail. */
const { SEASON } = require('../config/season');
const calendarService = require('../data/calendarService');
const archive = require('./archive');
const { saveSessionResult } = require('./persistence');
const { sessionsForRace } = require('./raceResults');
const { FINAL_STATUSES, isFinal, normalizeName } = require('./resultQuality');

const REQUEST = { caller: 'backfill' };

const TOPICS = {
  sessionInfo: 'SessionInfo', timingData: 'TimingData', timingAppData: 'TimingAppData', timingStats: 'TimingStats',
  weatherData: 'WeatherData', lapCount: 'LapCount', driverList: 'DriverList',
};
const REQUIRED = new Set(['sessionInfo', 'timingData']);

function isComplete(result) {
  return Boolean(result?.meta?.archive_path)
    && isFinal(result)
    && result.meta.source !== 'ergast-backfill'
    && result.results.every(d => 'interval' in d && Array.isArray(d.sectors) && d.sectors.length === 3);
}

async function fetchSession(sessionPath) {
  const entries = await Promise.all(Object.entries(TOPICS).map(async ([field, topic]) => {
    try {
      return [field, await archive.fetchJSON(`${sessionPath}${topic}.json`, REQUEST)];
    } catch (e) {
      if (REQUIRED.has(field) || e instanceof archive.ArchiveUnavailableError) throw e;
      return [field, {}];
    }
  }));
  const source = Object.fromEntries(entries);
  return { ...source, sessionInfo: { ...source.sessionInfo, Path: source.sessionInfo.Path || sessionPath } };
}

function wantedSessions(race) {
  const { qualifying, sprint_qualifying, sprint } = race.sessions;
  return [
    ['Sprint Qualifying', race.hasSprint && sprint_qualifying],
    ['Sprint', race.hasSprint && sprint],
    ['Qualifying', qualifying],
    ['Race', race.sessions.race],
  ].filter(([, time]) => time && new Date(time) < new Date());
}

async function runBackfill() {
  const races = calendarService.getCalendar();
  const missing = races.flatMap(race => {
    const saved = sessionsForRace(race, races);
    return wantedSessions(race)
      .filter(([name]) => !isComplete(saved.find(({ data }) => normalizeName(data.meta?.session_name) === normalizeName(name))?.data))
      .map(([name]) => ({ race, name }));
  });
  if (missing.length === 0) return { missing: 0, saved: 0 };

  const index = await archive.fetchJSON(`${SEASON}/Index.json`, REQUEST);
  let saved = 0;
  for (const { race, name } of missing) {
    // Match by name only: a Sprint also has Type "Race".
    const session = (index.Meetings || []).flatMap(m => m.Sessions || []).find(s =>
      normalizeName(s.Name) === normalizeName(name) && calendarService.findRaceByDate(s.StartDate)?.slug === race.slug);
    if (!session?.Path) continue;
    try {
      const fetched = await fetchSession(session.Path);
      // The archive can be read while a session is still running. Wait for F1 to confirm it.
      if (!FINAL_STATUSES.has(fetched.sessionInfo.SessionStatus)) continue;
      if (saveSessionResult(fetched).saved) saved++;
    } catch (e) {
      if (e instanceof archive.ArchiveUnavailableError) throw e;
      console.warn(`[BACKFILL] ${race.slug} ${name}:`, e.message);
    }
  }
  return { missing: missing.length, saved };
}

let running = null;

/** Never runs twice at once. A refused archive is retried on the archive client's own schedule. */
function backfillResults() {
  running ||= runBackfill().finally(() => { running = null; });
  return running;
}

module.exports = { backfillResults };
