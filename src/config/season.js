/** The one place that decides which championship season this API serves. */
const DEFAULT_SEASON = 2026;

function parseSeason(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_SEASON;
  if (!/^20\d{2}$/.test(String(raw).trim())) {
    throw new Error(`F1_SEASON must be a four digit year, received "${raw}"`);
  }
  return Number(raw);
}

const SEASON = parseSeason(process.env.F1_SEASON);

module.exports = { SEASON, DEFAULT_SEASON, parseSeason };
