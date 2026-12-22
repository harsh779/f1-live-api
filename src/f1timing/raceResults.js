/** Joins saved session results to the calendar, by date, so callers never depend on F1's numbering. */
const calendarService = require('../data/calendarService');
const { SEASON } = require('../config/season');
const { loadSeasonResults } = require('./persistence');
const { bestPerSession, normalizeName } = require('./resultQuality');

const ORDER = ['practice1', 'practice2', 'practice3', 'sprintqualifying', 'sprint', 'qualifying', 'race'];
const position = entry => ORDER.indexOf(normalizeName(entry.data.meta?.session_name));

/** Best copy of each saved session of a race, in weekend order, as {filename, data}. */
function sessionsForRace(race, races = calendarService.getCalendar()) {
  const season = race.season || SEASON;
  const own = loadSeasonResults(season)
    .filter(({ data }) => calendarService.findRaceByDate(data.meta?.date, races)?.slug === race.slug);
  return bestPerSession(own).sort((a, b) => position(a) - position(b));
}

/** Result document with its race identity added. The stored object is not modified. */
function withIdentity({ filename, data }, race) {
  return {
    ...data,
    filename,
    meta: { ...data.meta, season: Number(data.meta?.year) || SEASON, slug: race?.slug || null, race_round: race?.round || null },
  };
}

module.exports = { sessionsForRace, withIdentity };
