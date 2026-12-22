require('dotenv').config({ quiet: true });

const { SEASON } = require('./config/season');
const persistence     = require('./f1timing/persistence');
const state           = require('./f1timing/state');
const f1client        = require('./f1timing/client');
const { backfillResults } = require('./f1timing/backfill');
const calendarService = require('./data/calendarService');
const app             = require('./app');

const PORT = process.env.PORT || 3000;
const MINUTE = 60 * 1000;

const refreshCalendar = () => calendarService.refresh()
  .catch(e => console.warn('[CAL] Refresh failed:', e.message));
const backfill = () => backfillResults()
  .then(({ missing, saved }) => { if (missing) console.log(`[BACKFILL] ${saved} of ${missing} missing session(s) saved`); })
  .catch(e => console.warn('[BACKFILL]', e.message));

/** The database was unreachable at startup. Keep trying, or earlier results stay missing. */
function retryRehydration() {
  setTimeout(async () => { if (!await persistence.rehydrateFromTurso()) retryRehydration(); }, MINUTE).unref();
}

/**
 * The order matters. Everything already known is restored before the live feed
 * connects, because the feed's first message can end a session and store its
 * result, and that decision has to see the copies we already hold.
 */
async function bootstrap() {
  await persistence.initTurso();
  if (!await persistence.rehydrateFromTurso()) retryRehydration();
  state.restore();
  calendarService.hookSessionInfo(state);
  await calendarService.init();

  // The feed connects before the slow page-by-page calendar refresh, so a restart
  // in the middle of a session is back within seconds.
  f1client.start();
  refreshCalendar().then(backfill);
  setInterval(refreshCalendar, 15 * MINUTE);
  setInterval(backfill, 10 * MINUTE);
}

// HOST limits who can connect, for example 127.0.0.1 when the app runs this service itself.
const server = app.listen(...[PORT, process.env.HOST].filter(Boolean), () => {
  console.log(`F1 Live Timing API for season ${SEASON} running on http://localhost:${PORT}`);
});

bootstrap().catch(e => {
  console.error('[STARTUP] Failed:', e);
  process.exit(1);
});

/** Save live state before the host stops the process, so a restart loses nothing. */
async function shutdown(signal) {
  console.log(`[SHUTDOWN] ${signal}`);
  const recorded = f1client.stop();
  server.close();
  await Promise.race([Promise.all([state.persistNow({ final: true }), recorded]), new Promise(resolve => setTimeout(resolve, 5000))]);
  process.exit(0);
}
process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
