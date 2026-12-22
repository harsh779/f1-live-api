const { Router } = require('express');
const { SEASON } = require('../config/season');
const calendarService = require('../data/calendarService');
const { RESULT_FILENAME_RE, loadResult, loadSeasonResults } = require('../f1timing/persistence');
const { sessionsForRace, withIdentity } = require('../f1timing/raceResults');

const router = Router();

/** Reads ?season=, defaulting to the season this API serves. */
router.use(async (req, res, next) => {
  const raw = req.query.season;
  if (raw !== undefined && !/^20\d{2}$/.test(raw)) return res.status(400).json({ error: 'season must be a four digit year' });
  req.season = raw === undefined ? SEASON : Number(raw);
  req.races  = await calendarService.getSeasonRaces(req.season);
  next();
});

const identify = (entry, races) => withIdentity(entry, calendarService.findRaceByDate(entry.data.meta?.date, races));

/** GET /results?season= - list saved sessions */
router.get('/', (req, res) => {
  res.json(loadSeasonResults(req.season).map(entry => {
    const { filename, meta } = identify(entry, req.races);
    return {
      filename,
      season:       meta.season,
      slug:         meta.slug,
      race_round:   meta.race_round,
      round:        meta.round        || null,
      meeting:      meta.meeting      || null,
      session_name: meta.session_name || null,
      session_type: meta.session_type || null,
      date:         meta.date         || null,
      circuit:      meta.circuit      || null,
    };
  }));
});

/**
 * GET /results/race/:slug?season= - every saved session of one race weekend.
 * The race is named by its calendar slug, so the answer can never belong to a
 * different Grand Prix. A known race with nothing saved returns an empty list.
 */
router.get('/race/:slug', (req, res) => {
  const race = req.races.find(r => r.slug === req.params.slug);
  if (!race) return res.status(404).json({ error: `Race ${req.params.slug} is not in the ${req.season} calendar` });
  res.json({
    season:   req.season,
    slug:     race.slug,
    round:    race.round,
    name:     race.name,
    sessions: sessionsForRace(race, req.races).map(entry => withIdentity(entry, race)),
  });
});

/** GET /results/round/:round?season= - sessions by F1's meeting number, which is not the league round */
router.get('/round/:round', (req, res) => {
  const round = String(req.params.round).padStart(2, '0');
  const entries = loadSeasonResults(req.season).filter(({ filename }) => filename.includes(`_R${round}_`));
  if (entries.length === 0) return res.status(404).json({ error: `No results for round ${req.params.round}` });
  res.json(entries.map(entry => identify(entry, req.races)));
});

/** GET /results/:filename - single saved session result */
router.get('/:filename', async (req, res) => {
  const { filename } = req.params;
  if (!RESULT_FILENAME_RE.test(filename)) return res.status(400).json({ error: 'Invalid filename' });
  const data = loadResult(filename);
  if (!data) return res.status(404).json({ error: 'Result not found' });
  const races = await calendarService.getSeasonRaces(Number(filename.slice(0, 4)));
  res.json(identify({ filename, data }, races));
});

module.exports = router;
