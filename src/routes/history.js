const { Router } = require('express');
const archive = require('../f1timing/archive');
const { BoundedCache } = require('../f1timing/cache');

const router = Router();

const REQUEST = { caller: 'history', headers: { 'User-Agent': 'BestHTTP' } };
const cache = new BoundedCache({ max: 50, ttlMs: 5 * 60 * 1000 });

const getCached = key => cache.get(key);
const setCache  = (key, data) => cache.set(key, data);
const fetchJson = path => archive.fetchJSON(path, REQUEST);

/** 503 when F1 refuses the archive, 502 for any other upstream fault. */
function sendUpstreamError(res, err, message, extra = {}) {
  const refused = err instanceof archive.ArchiveUnavailableError;
  res.status(refused ? 503 : 502).json({
    error: refused ? 'F1 archive is refusing access' : message,
    detail: err.message,
    ...(refused && { archive: archive.getHealth() }),
    ...extra,
  });
}

/**
 * GET /history - list available seasons
 * Archive format: { Years: [{ Year: 2024, Path: "2024/" }, ...] }
 */
router.get('/', async (req, res) => {
  try {
    const cached = getCached('index');
    if (cached) return res.json(cached);

    const index = await fetchJson('Index.json');
    const years = (index.Years || []).map(y => y.Year).sort((a, b) => b - a);
    const result = {
      description: 'F1 historical session archive from livetiming.formula1.com',
      years,
      usage: 'GET /history/:year for meetings, then use session paths for data',
    };
    setCache('index', result);
    res.json(result);
  } catch (err) {
    sendUpstreamError(res, err, 'Failed to fetch archive index');
  }
});

/**
 * GET /history/session?path=2024/2024-03-02_Bahrain/2024-03-02_Race/&topic=TimingData
 * Fetch archived session data by path and topic.
 * Must be defined before /:year to avoid route shadowing.
 */
router.get('/session', async (req, res) => {
  const { path: sessionPath, topic = 'SessionInfo' } = req.query;
  if (!sessionPath) {
    return res.status(400).json({ error: 'path query param required (from /history/:year session paths)' });
  }

  const allowed = [
    'SessionInfo', 'TimingData', 'TimingAppData', 'TimingStats',
    'WeatherData', 'TrackStatus', 'RaceControlMessages', 'DriverList',
    'LapCount', 'TopThree', 'TeamRadio', 'SessionData',
    'ExtrapolatedClock', 'Heartbeat',
  ];
  if (!allowed.includes(topic)) {
    return res.status(400).json({ error: `Invalid topic. Available: ${allowed.join(', ')}` });
  }

  // Sanitise path - only allow alphanumerics, dashes, underscores, slashes, dots
  if (!/^[\w\-./]+$/.test(sessionPath) || sessionPath.includes('..')) {
    return res.status(400).json({ error: 'Invalid path' });
  }

  const archiveUrl = `${sessionPath}${topic}.json`;
  const cacheKey = `session:${sessionPath}:${topic}`;

  try {
    const cached = getCached(cacheKey);
    if (cached) return res.json(cached);

    const data = await fetchJson(archiveUrl);
    setCache(cacheKey, data);
    res.json(data);
  } catch (err) {
    sendUpstreamError(res, err, 'Failed to fetch archive data', { hint: `Tried: ${archiveUrl}` });
  }
});

/**
 * GET /history/:year - list meetings and sessions for a year
 * Year index: { Year: 2024, Meetings: [{ Key, Name, Location, Sessions: [...] }] }
 */
router.get('/:year', async (req, res) => {
  const { year } = req.params;
  if (!/^\d{4}$/.test(year)) return res.status(400).json({ error: 'Invalid year' });

  const cacheKey = `year:${year}`;
  try {
    const cached = getCached(cacheKey);
    if (cached) return res.json(cached);

    const data = await fetchJson(`${year}/Index.json`);
    const meetings = (data.Meetings || []).map(m => ({
      key:      m.Key || null,
      name:     m.Name || null,
      location: m.Location || null,
      country:  m.Country?.Name || null,
      path:     m.Path || null,
      sessions: (m.Sessions || []).map(s => ({
        key:        s.Key || null,
        name:       s.Name || null,
        type:       s.Type || null,
        path:       s.Path || null,
        start_date: s.StartDate || null,
        end_date:   s.EndDate || null,
      })),
    }));

    const result = {
      year: parseInt(year),
      total: meetings.length,
      meetings,
      usage: 'Use session path with GET /history/session?path=<path>&topic=TimingData',
    };
    setCache(cacheKey, result);
    res.json(result);
  } catch (err) {
    sendUpstreamError(res, err, `Failed to fetch ${year} data`);
  }
});

module.exports = router;
