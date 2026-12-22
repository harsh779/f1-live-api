const fs   = require('fs');
const path = require('path');
const { SEASON } = require('../config/season');
const { toList } = require('./merge');
const { isBetterResult, isUsableResult, bestPerSession, normalizeName } = require('./resultQuality');

const DATA_DIR        = process.env.DATA_DIR || path.join(__dirname, '../data');
const RESULTS_DIR     = path.join(DATA_DIR, 'results');
const LAST_STATE_FILE = path.join(DATA_DIR, 'last_state.json');
const RESULT_FILENAME_RE = /^\d{4}_R\d{2}_\w+\.json$/;

// Ensure results directory exists
if (!fs.existsSync(RESULTS_DIR)) fs.mkdirSync(RESULTS_DIR, { recursive: true });

/** Write through a temporary file so a crash can never leave half a file behind. */
function writeFileAtomic(filepath, content) {
  const temp = `${filepath}.${process.pid}.tmp`;
  fs.writeFileSync(temp, content, 'utf8');
  fs.renameSync(temp, filepath);
}

function parseResult(text) {
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

function readResultFile(filename) {
  try { return parseResult(fs.readFileSync(path.join(RESULTS_DIR, filename), 'utf8')); } catch { return null; }
}

const { createWriteQueue } = require('./writeQueue');
const { createRecordingStore } = require('./recorder');

// ── Turso client (optional - gracefully degraded if env vars absent) ──────────
let _turso = null;
function getTurso() {
  if (_turso) return _turso;
  const url   = process.env.TURSO_DATABASE_URL;
  const token = process.env.TURSO_AUTH_TOKEN;
  if (!url || !token) return null;
  try {
    const { createClient } = require('@libsql/client');
    _turso = createClient({ url, authToken: token });
    return _turso;
  } catch (e) {
    console.warn('[TURSO] Failed to create client:', e.message);
    return null;
  }
}

const recordings = createRecordingStore(getTurso);

/** Ensure Turso tables exist. Called once at startup. */
async function initTurso() {
  const db = getTurso();
  if (!db) {
    console.warn('[TURSO] Skipping init - TURSO_DATABASE_URL / TURSO_AUTH_TOKEN not set');
    return;
  }
  try {
    await db.executeMultiple(`
      CREATE TABLE IF NOT EXISTS f1_session_results (
        filename TEXT PRIMARY KEY,
        data     TEXT NOT NULL,
        saved_at INTEGER DEFAULT (unixepoch())
      );
      CREATE TABLE IF NOT EXISTS f1_kv_store (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    await recordings.init();
    console.log('[TURSO] Tables ready');
  } catch (e) {
    console.error('[TURSO] Init error:', e.message);
  }
}

const writes = createWriteQueue();

/**
 * Store an accepted result in Turso as well. The database can hold a fuller copy
 * than this disk (a fresh container whose rehydration failed), so the same quality
 * rule applies there, and a better database copy is brought back to disk. The
 * update names the copy it replaces, because during a deploy two servers write.
 */
function mirrorResult(filename, data) {
  const db = getTurso();
  if (!db) return;
  writes.add(filename, async () => {
    const text = JSON.stringify(data);
    const { rows: [row] } = await db.execute({ sql: 'SELECT data FROM f1_session_results WHERE filename = ?', args: [filename] });
    if (row?.data === text) return;
    const existing = parseResult(row?.data);
    if (existing && !isBetterResult(data, existing)) {
      console.warn(`[TURSO] Kept the better stored copy of ${filename}`);
      writeFileAtomic(path.join(RESULTS_DIR, filename), JSON.stringify(existing, null, 2));
      return;
    }
    const { rowsAffected } = row
      ? await db.execute({ sql: 'UPDATE f1_session_results SET data = ?, saved_at = unixepoch() WHERE filename = ? AND data = ?', args: [text, filename, row.data] })
      : await db.execute({ sql: 'INSERT INTO f1_session_results (filename, data) VALUES (?, ?) ON CONFLICT DO NOTHING', args: [filename, text] });
    if (!rowsAffected) throw new Error('another server stored a copy at the same moment');
  });
}

/** Store a value in Turso. Written in the background; the newest value wins. */
function saveKV(key, value) {
  const db = getTurso();
  if (!db) return;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  writes.add(`kv:${key}`, () => db.execute({ sql: 'INSERT OR REPLACE INTO f1_kv_store (key, value) VALUES (?, ?)', args: [key, text] }));
}

async function loadKV(key) {
  const db = getTurso();
  if (!db) return null;
  const rows = await db.execute({ sql: 'SELECT value FROM f1_kv_store WHERE key = ?', args: [key] });
  return rows.rows[0]?.value || null;
}

/**
 * On startup: pull any session result files stored in Turso that are missing
 * from the local filesystem (e.g. after an ephemeral container restart), and
 * send back any that are better here. Returns false when Turso did not answer.
 */
async function rehydrateFromTurso() {
  const db = getTurso();
  if (!db) return true;
  try {
    // Rehydrate session results
    const rows = await db.execute('SELECT filename, data FROM f1_session_results');
    let restored = 0;
    const remote = new Map(rows.rows.map(row => [row.filename, parseResult(row.data)]));
    for (const row of rows.rows) {
      const stored = parseResult(row.data);
      if (!RESULT_FILENAME_RE.test(row.filename) || !isUsableResult(stored)) continue;
      const local = readResultFile(row.filename);
      if (local && !isBetterResult(stored, local)) continue;
      try {
        writeFileAtomic(path.join(RESULTS_DIR, row.filename), JSON.stringify(stored, null, 2));
        restored++;
      } catch (e) {
        console.warn(`[TURSO] Failed to write ${row.filename}:`, e.message);
      }
    }
    if (restored > 0) console.log(`[TURSO] Rehydrated ${restored} session result(s) from Turso`);

    for (const filename of listResults(null)) {
      const local = readResultFile(filename);
      if (!isUsableResult(local)) continue;
      const stored = remote.get(filename);
      if (!isUsableResult(stored) || (JSON.stringify(local) !== JSON.stringify(stored) && isBetterResult(local, stored))) mirrorResult(filename, local);
    }

    // Rehydrate last_state
    if (!loadLastState()) {
      const kv = await db.execute({ sql: "SELECT value FROM f1_kv_store WHERE key = 'last_state'", args: [] });
      if (kv.rows.length > 0) {
        try {
          writeFileAtomic(LAST_STATE_FILE, kv.rows[0].value);
          console.log('[TURSO] Rehydrated last_state from Turso');
        } catch {}
      }
    }
    return true;
  } catch (e) {
    console.warn('[TURSO] Rehydrate failed:', e.message);
    return false;
  }
}

// ── Core persistence (fs-primary, Turso mirrored) ─────────────────────────────

/**
 * Turn one session's raw feed state into the stored result document.
 * The same builder serves live captures and archive backfill.
 */
/** F1's own starting place, after penalties. 0 is a pit lane start. Undefined when F1 did not send one. */
function startingPlace(value) {
  const place = value === undefined || value === null || value === '' ? NaN : Number(value);
  return Number.isInteger(place) && place >= 0 ? place : undefined;
}

function buildSessionResult({ sessionInfo, timingData, timingAppData, timingStats, weatherData, lapCount, driverList }) {
  const lines = timingData?.Lines || {};
  const appLines = timingAppData?.Lines || {};
  const statLines = timingStats?.Lines || {};

  const startsFromGrid = sessionInfo.Type === 'Race';

  // Build classified results
  const results = Object.entries(lines)
    .filter(([num]) => /^\d+$/.test(num))
    .map(([num, td]) => {
      const app  = appLines[num] || {};
      const stat = statLines[num] || {};
      const stintsArr = toList(app.Stints);
      const sessionStats = toList(td.Stats);
      const finalSessionStats = [...sessionStats].reverse().find(s =>
        s?.TimeDifftoPositionAhead || s?.TimeDiffToFastest
      ) || {};
      const personalBestLap = stat.PersonalBestLapTime || stat.PersonalFastestLap || {};
      const position = parseInt(td.Position) || null;

      return {
        position,
        driver_number: num,
        grid: startsFromGrid ? startingPlace(app.GridPos) : undefined,
        laps_completed: td.NumberOfLaps || null,
        gap_to_leader: position === 1 ? null : (td.GapToLeader || finalSessionStats.TimeDiffToFastest || null),
        interval: position === 1 ? null : (td.IntervalToPositionAhead?.Value || finalSessionStats.TimeDifftoPositionAhead || null),
        best_lap_time: personalBestLap.Value || td.BestLapTime?.Value || null,
        best_lap_number: personalBestLap.Lap || td.BestLapTime?.Lap || null,
        retired:       td.Retired  || false,
        stopped:       td.Stopped  || false,
        in_pit:        td.InPit    || false,
        sectors: [0, 1, 2].map(i => {
          const sector = td.Sectors?.[i] || {};
          const bestSector = stat.BestSectors?.[i] || {};
          const segmentList = toList(sector.Segments);
          return {
            value: bestSector.Value || sector.Value || sector.PreviousValue || null,
            personal_best: Boolean(sector.PersonalFastest),
            overall_best: bestSector.Position === 1 || Boolean(sector.OverallFastest),
            stopped: Boolean(sector.Stopped),
            segments: segmentList.map((segment, index) => ({
              index,
              status: segment?.Status ?? 0,
            })),
          };
        }),
        stints: stintsArr.map(s => ({
          stint:    s.TyreLife || null,
          compound: s.Compound || null,
          new:      s.New      || false,
          laps:     s.TotalLaps || null,
        })),
        speed_traps: {
          i1: stat.BestSpeeds?.I1?.Value || td.Speeds?.I1?.Value || null,
          i2: stat.BestSpeeds?.I2?.Value || td.Speeds?.I2?.Value || null,
          fl: stat.BestSpeeds?.FL?.Value || td.Speeds?.FL?.Value || null,
          st: stat.BestSpeeds?.ST?.Value || td.Speeds?.ST?.Value || null,
        },
      };
    })
    .sort((a, b) => (a.position || 99) - (b.position || 99));

  // Fastest lap
  let fastestLap = null;
  Object.entries(statLines)
    .filter(([num]) => /^\d+$/.test(num))
    .forEach(([num, stat]) => {
      const personalBestLap = stat.PersonalBestLapTime || stat.PersonalFastestLap;
      if (personalBestLap?.Position === 1 || personalBestLap?.OverallFastest) {
        fastestLap = { driver_number: num, time: personalBestLap.Value, lap: personalBestLap.Lap };
      }
    });

  // Build compact driver lookup from DriverList
  const drivers = {};
  if (driverList) {
    Object.entries(driverList).filter(([num]) => /^\d+$/.test(num)).forEach(([num, d]) => {
      drivers[num] = {
        name: [d.FirstName, d.LastName].filter(Boolean).join(' ') || d.Tla || null,
        acronym: d.Tla || null,
        team: d.TeamName || null,
        team_color: d.TeamColour ? '#' + d.TeamColour : null,
      };
    });
  }

  const year = Number(sessionInfo.StartDate?.slice(0, 4)) || SEASON;
  return {
    meta: {
      year,
      season: year,
      round: sessionInfo.Meeting?.Number || null,
      meeting: sessionInfo.Meeting?.Name || null,
      circuit: sessionInfo.Meeting?.Circuit?.ShortName || null,
      session_name: sessionInfo.Name || null,
      session_status: sessionInfo.SessionStatus || null,
      session_type: (sessionInfo.Name || '').includes('Sprint') ? 'Sprint ' + (sessionInfo.Type || '') : (sessionInfo.Type || null),
      date: sessionInfo.StartDate || null,
      total_laps: lapCount?.TotalLaps || null,
      archive_path: sessionInfo.Path || null,
      saved_at: new Date().toISOString(),
    },
    drivers,
    weather: weatherData || {},
    fastest_lap: fastestLap,
    results,
  };
}

/** File name for a result: YYYY_R{F1 meeting number}_{Session}.json, e.g. 2026_R01_Race.json */
function filenameFor(result) {
  const part  = value => String(value || '').trim().replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const { year, round, meeting, session_name } = result.meta;
  const prefix = `${year}_R${String(round || 0).padStart(2, '0')}`;
  const name = `${prefix}_${part(session_name) || 'Session'}.json`;

  // F1 can renumber meetings mid-season. Never let one event overwrite another.
  const existing = readResultFile(name);
  const sameEvent = !existing || normalizeName(existing.meta?.meeting) === normalizeName(meeting);
  return sameEvent ? name : `${prefix}_${part(meeting)}_${part(session_name) || 'Session'}.json`;
}

/**
 * Store a session result, unless it would lose information.
 * @returns {{filename: string|null, saved: boolean, reason?: string}} filename is
 *   null when there is nothing usable to store; saved is false when an equal or
 *   fuller copy was kept instead.
 */
function saveSessionResult(source) {
  try {
    const result = buildSessionResult(source);
    if (!isUsableResult(result)) return { filename: null, saved: false, reason: 'no classification' };

    const filename = filenameFor(result);
    const existing = readResultFile(filename);
    if (existing && !isBetterResult(result, existing)) {
      console.log(`[F1] Kept the fuller stored copy of ${filename}`);
      return { filename, saved: false, reason: 'stored copy is fuller' };
    }

    writeFileAtomic(path.join(RESULTS_DIR, filename), JSON.stringify(result, null, 2));
    console.log(`[F1] Session saved: ${filename} (${result.results.length} drivers)`);
    mirrorResult(filename, result);
    return { filename, saved: true };
  } catch (err) {
    console.error('[F1] Failed to save session result:', err.message);
    return { filename: null, saved: false, reason: err.message };
  }
}

/** Saved result file names, newest first, for one season or for all of them (season = null). */
function listResults(season = SEASON) {
  return fs.readdirSync(RESULTS_DIR)
    .filter(f => RESULT_FILENAME_RE.test(f) && (season == null || f.startsWith(`${season}_`)))
    .sort()
    .reverse();
}

const resultCache = new Map(); // filename -> { stamp, data }

/** Load one saved result. Parsed files are reused until the file changes. */
function loadResult(filename) {
  if (!RESULT_FILENAME_RE.test(filename)) return null;
  let stamp;
  try {
    const { mtimeMs, size } = fs.statSync(path.join(RESULTS_DIR, filename));
    stamp = `${mtimeMs}:${size}`;
  } catch {
    resultCache.delete(filename);
    return null;
  }
  const cached = resultCache.get(filename);
  if (cached?.stamp === stamp) return cached.data;
  const data = readResultFile(filename);
  resultCache.set(filename, { stamp, data });
  return data;
}

/** Every usable result of a season as {filename, data}. */
function loadSeasonResults(season = SEASON) {
  return listResults(season)
    .map(filename => ({ filename, data: loadResult(filename) }))
    .filter(entry => isUsableResult(entry.data));
}

/** One result per event for a session name such as Race or Sprint. */
function loadResultsByType(type, season = SEASON) {
  return bestPerSession(loadSeasonResults(season))
    .filter(({ data }) => normalizeName(data.meta?.session_name) === normalizeName(type))
    .map(({ data }) => data);
}

const REMOTE_STATE_MS = 5 * 60_000;
let remoteStateAt = 0;

/**
 * Persist the current live state to disk, and to the database at most every five minutes:
 * each copy is the whole state, and hosting counts it as traffic. `final` saves it everywhere now.
 */
function saveLastState(snapshot, { final = false } = {}) {
  try {
    const text = JSON.stringify(snapshot);
    writeFileAtomic(LAST_STATE_FILE, text);
    if (final || Date.now() - remoteStateAt >= REMOTE_STATE_MS) {
      remoteStateAt = Date.now();
      saveKV('last_state', text);
    }
    return writes.flush();
  } catch (e) {
    console.warn('[F1] Failed to persist live state:', e.message);
    return Promise.resolve();
  }
}

/** Load the last persisted state snapshot. Returns null if not found. */
function loadLastState() {
  try {
    if (!fs.existsSync(LAST_STATE_FILE)) return null;
    return JSON.parse(fs.readFileSync(LAST_STATE_FILE, 'utf8'));
  } catch { return null; }
}

module.exports = {
  DATA_DIR,
  RESULT_FILENAME_RE,
  buildSessionResult,
  writeFileAtomic,
  loadSeasonResults,
  saveSessionResult,
  listResults,
  loadResult,
  loadResultsByType,
  saveLastState,
  recordings,
  loadLastState,
  saveKV,
  flushWrites: writes.flush,
  loadKV,
  initTurso,
  rehydrateFromTurso,
};
