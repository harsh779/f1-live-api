const { Router } = require('express');
const persistence = require('../f1timing/persistence');

const router = Router();

/** GET /recordings - raw feed recordings of the newest sessions */
router.get('/', async (_req, res) => res.json({ recordings: await persistence.recordings.list() }));

/** GET /recordings/:session - one recording, gzipped lines of {at, frame} */
router.get('/:session', async (req, res) => {
  const body = await persistence.recordings.read(req.params.session);
  if (!body) return res.status(404).json({ error: 'Recording not found' });
  res.set({ 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${req.params.session.replace(/[^\w-]/g, '')}.ndjson.gz"` }).send(body);
});

module.exports = router;
