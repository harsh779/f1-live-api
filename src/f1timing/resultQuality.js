/**
 * Decides which of two copies of a session result to keep. Results arrive from
 * the live feed, from F1's archive and from Turso, in any order, and any of
 * them can be partial. A copy may only be replaced by one at least as good.
 */
function normalizeName(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

const classified = result => (Array.isArray(result?.results) ? result.results : []).filter(r => r?.position);

const isUsableResult = result => classified(result).length > 0;

/** How much supporting detail a result carries, beyond the order itself. */
function detailScore(result) {
  const rows = classified(result);
  const fields = rows.reduce((sum, r) => sum
    + (r.laps_completed != null) + (r.best_lap_time != null) + (r.interval != null || r.gap_to_leader != null)
    + (r.grid != null) + ((r.stints || []).length > 0) + ((r.sectors || []).some(s => s?.value) ? 1 : 0), 0);
  return fields + (result?.meta?.archive_path ? 1 : 0) + (result?.meta?.total_laps ? 1 : 0);
}

const FINAL_STATUSES = new Set(['Finalised', 'Ends']);

/**
 * Has F1 confirmed this result? Copies saved before the status was recorded
 * carry none and are trusted, because they were all saved after their session.
 */
const isFinal = result => !result?.meta?.session_status || FINAL_STATUSES.has(result.meta.session_status);

const outcome = result => JSON.stringify(classified(result)
  .map(r => [String(r.driver_number), r.position, Boolean(r.retired), Boolean(r.stopped)])
  .sort((a, b) => a[1] - b[1]));

/**
 * True when candidate should replace existing. A confirmed result always beats an
 * unconfirmed one. Otherwise more classified drivers wins. At
 * equal size a changed outcome is a correction from F1 and wins; for the same
 * outcome the more detailed copy wins, and the candidate wins a tie.
 */
function isBetterResult(candidate, existing) {
  if (isUsableResult(existing) && isFinal(existing) !== isFinal(candidate)) return isFinal(candidate);
  const difference = classified(candidate).length - classified(existing).length;
  if (difference !== 0) return difference > 0;
  if (outcome(candidate) !== outcome(existing)) return true;
  return detailScore(candidate) >= detailScore(existing);
}

const savedAt = ({ data }) => Date.parse(data?.meta?.saved_at || data?.meta?.date || '') || 0;

/** Rank stored copies: fullest classification, then detail, then newest. */
function compareStored(a, b) {
  return isFinal(b.data) - isFinal(a.data)
    || classified(b.data).length - classified(a.data).length
    || detailScore(b.data) - detailScore(a.data)
    || savedAt(b) - savedAt(a);
}

/** Collapse duplicate files to one per calendar day and session. Entries are {filename, data}. */
function bestPerSession(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const { date, meeting, session_name } = entry.data.meta || {};
    const key = `${date ? String(date).slice(0, 10) : normalizeName(meeting)}|${normalizeName(session_name)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  return [...groups.values()].map(group => group.sort(compareStored)[0]);
}

/** Laps per driver and places without duplicates: the signature of one finished session. */
function classificationKey(lines) {
  const rows = Object.entries(lines || {}).filter(([num]) => /^\d+$/.test(num));
  const places = rows.map(([, line]) => Number(line.Position));
  if (!rows.length || places.some(place => !Number.isInteger(place)) || new Set(places).size !== rows.length) return null;
  return {
    laps: JSON.stringify(rows.map(([num, line]) => [num, line.NumberOfLaps ?? null])),
    order: JSON.stringify(rows.map(([num, line]) => [num, line.Position, Boolean(line.Retired), Boolean(line.Stopped)])),
  };
}

module.exports = { classificationKey, FINAL_STATUSES, isFinal, normalizeName, isUsableResult, isBetterResult, bestPerSession, classifiedCount: r => classified(r).length };
