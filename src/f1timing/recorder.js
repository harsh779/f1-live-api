/**
 * Keeps the raw feed of the newest sessions, so that a fault can be replayed and
 * tests can run on what F1 really sent. F1's own archive refuses access.
 *
 * Telemetry is most of the feed and always has the same shape, so only one in
 * forty of those messages is kept. Every part is written once and is limited in
 * size, because hosting counts it as traffic.
 */
const zlib = require('zlib');

const LIVE = new Set(['Started', 'Aborted']);
const TELEMETRY = /"(CarData|Position)\.z"/;
const TELEMETRY_KEPT = 40;
const MINUTE = 60_000;

function createRecorder({ state, store, now = Date.now, partMs = 5 * MINUTE, partBytes = 512 * 1024, afterMs = 20 * MINUTE, maxBytes = 6 * 1024 * 1024, log = console }) {
  let current = null; // { id, key, lines, size, stored, startedAt, liveAt, telemetry }

  function sessionId(info) {
    const day = String(info.StartDate || new Date(now()).toISOString()).slice(0, 10);
    const label = `${info.Meeting?.Name || 'Session'} ${info.Name || info.Type || ''}`;
    return `${day}_${label.normalize('NFD').replace(/[^\w ]/g, '').trim().replace(/\s+/g, '_')}`.slice(0, 100);
  }

  async function flush() {
    if (!current?.lines.length) return;
    const { id, lines } = current;
    const recording = current;
    current.lines = []; current.size = 0; current.startedAt = now();
    const payload = zlib.gzipSync(lines.join('\n') + '\n');
    if (recording.stored + payload.length > maxBytes) {
      if (!recording.full) log.warn(`[RECORDER] ${id} reached its size limit`);
      recording.full = true;
      return;
    }
    recording.stored += payload.length;
    try { await store.save(id, now(), payload); } catch (error) { log.warn('[RECORDER] Part not stored:', error.message); }
  }

  async function end() {
    await flush();
    if (!current) return;
    log.log(`[RECORDER] ${current.id} recorded, ${Math.round(current.stored / 1024)} KB`);
    current = null;
    await store.prune().catch(error => log.warn('[RECORDER]', error.message));
  }

  /** Called every few seconds: decides whether a session is being recorded. */
  async function tick() {
    const info = state.sessionInfo || {};
    const live = state.connected && info.Key != null && LIVE.has(info.SessionStatus);
    if (current && current.key !== info.Key) await end();
    if (!current && live) {
      current = { id: sessionId(info), key: info.Key, lines: [], size: 0, stored: 0, startedAt: now(), liveAt: now(), telemetry: 0 };
      log.log(`[RECORDER] Recording ${current.id}`);
      state.emit('snapshot:wanted'); // a replay needs the complete state first
    }
    if (!current) return;
    if (live) current.liveAt = now();
    if (now() - current.liveAt > afterMs) return end(); // late corrections are part of the session
    if (current.size >= partBytes || now() - current.startedAt >= partMs) await flush();
  }

  return {
    tick, end,
    get active() { return current?.id || null; },
    frame(text) {
      if (!current || current.full || text.includes('"type":6')) return;
      if (text.includes('"feed"') && TELEMETRY.test(text) && current.telemetry++ % TELEMETRY_KEPT) return;
      const line = JSON.stringify({ at: now(), frame: text });
      current.lines.push(line);
      current.size += line.length;
    }
  };
}

/** Recordings in the database. Without a database nothing is recorded. */
function createRecordingStore(getDb, { keep = 12 } = {}) {
  const run = (sql, args = []) => { const db = getDb(); return db ? db.execute({ sql, args }) : Promise.resolve({ rows: [] }); };
  return {
    init: () => run('CREATE TABLE IF NOT EXISTS f1_recordings (session TEXT NOT NULL, part INTEGER NOT NULL, payload BLOB NOT NULL, PRIMARY KEY (session, part))'),
    save: (session, part, payload) => run('INSERT OR REPLACE INTO f1_recordings (session, part, payload) VALUES (?, ?, ?)', [session, part, payload]),
    prune: () => run(`DELETE FROM f1_recordings WHERE session NOT IN
      (SELECT session FROM f1_recordings GROUP BY session ORDER BY MIN(part) DESC LIMIT ?)`, [keep]),
    list: async () => (await run('SELECT session, MIN(part) AS started, COUNT(*) AS parts, SUM(LENGTH(payload)) AS bytes FROM f1_recordings GROUP BY session ORDER BY started DESC')).rows
      .map(row => ({ session: row.session, started: new Date(Number(row.started)).toISOString(), parts: Number(row.parts), bytes: Number(row.bytes) })),
    /** Gzip parts can simply follow each other. */
    async read(session) {
      const { rows } = await run('SELECT payload FROM f1_recordings WHERE session = ? ORDER BY part', [session]);
      return rows.length ? Buffer.concat(rows.map(row => Buffer.from(row.payload))) : null;
    }
  };
}

module.exports = { createRecorder, createRecordingStore };
