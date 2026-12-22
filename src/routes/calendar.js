const { Router } = require('express');
const calendarService = require('../data/calendarService');

const router = Router();

/** GET /calendar - full season calendar */
/** Until the first refresh has finished there is nothing to say. An empty list would look like an answer. */
function requireCalendar(_req, res, next) {
  if (calendarService.getCalendar().length > 0) return next();
  res.set('Retry-After', '10').status(503).json({ error: 'The calendar is still loading. Try again in a few seconds.' });
}

router.get('/', requireCalendar, (req, res) => {
  res.json(calendarService.getCalendar());
});

const REFRESH_INTERVAL_MS = 60 * 1000;
let lastAttempt = 0;

/** POST /calendar/refresh - at most one real refresh a minute, however many callers ask */
router.post('/refresh', async (_req, res) => {
  const reply = refreshed => res.json({
    ok: true,
    refreshed,
    last_refresh: calendarService.getLastRefresh(),
    omitted: calendarService.getOmitted(),
    calendar: calendarService.getCalendar(),
  });
  if (Date.now() - lastAttempt < REFRESH_INTERVAL_MS) return reply(false);
  lastAttempt = Date.now();
  try {
    await calendarService.refresh();
    reply(true);
  } catch (e) {
    res.status(502).json({ ok: false, error: e.message });
  }
});

/** GET /calendar/next - next upcoming session */
router.get('/next', requireCalendar, (req, res) => {
  const now = new Date();

  for (const race of calendarService.getCalendar()) {
    const sessions = race.sessions;
    const sessionOrder = race.hasSprint
      ? ['fp1', 'sprint_qualifying', 'sprint', 'qualifying', 'race']
      : ['fp1', 'fp2', 'fp3', 'qualifying', 'race'];

    for (const key of sessionOrder) {
      if (!sessions[key]) continue;
      const sessionTime = new Date(sessions[key]);
      if (sessionTime > now) {
        return res.json({
          season:       race.season,
          slug:         race.slug,
          round:        race.round,
          meeting:      race.name,
          circuit:      race.circuit,
          country:      race.country,
          city:         race.city,
          session:      key,
          session_time: sessions[key],
          minutes_away: Math.round((sessionTime - now) / 60000),
          has_sprint:   race.hasSprint,
          track:        race.track,
          all_sessions: sessions,
        });
      }
    }
  }

  res.json({ message: 'Season complete' });
});

/** GET /calendar/current - the current race weekend (if ongoing) */
router.get('/current', requireCalendar, (req, res) => {
  const now = new Date();

  const current = calendarService.getCalendar().find(race => {
    const firstSession = new Date(race.sessions.fp1 || race.sessions.sprint_qualifying);
    const lastSession  = new Date(race.sessions.race);
    lastSession.setHours(lastSession.getHours() + 4); // buffer after race ends
    return now >= firstSession && now <= lastSession;
  });

  if (!current) {
    return res.json({ active: false, message: 'No race weekend currently active' });
  }

  res.json({ active: true, ...current });
});

/** GET /calendar/:round - specific round */
router.get('/:round', requireCalendar, (req, res) => {
  const round = parseInt(req.params.round);
  const race  = calendarService.getCalendar().find(r => r.round === round);
  if (!race) return res.status(404).json({ error: `Round ${round} not found` });
  res.json(race);
});

module.exports = router;
