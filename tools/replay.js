#!/usr/bin/env node
/**
 * Runs a recorded session through the real feed code and reports what came out.
 *
 *   node tools/replay.js 2027-03-12_Bahrain_Grand_Prix_Practice_1.ndjson.gz
 *
 * Fails when a message cannot be processed or no classification results.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

function replay(file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f1-replay-'));
  process.env.DATA_DIR = dir;
  delete process.env.TURSO_DATABASE_URL;
  const state = require('../src/f1timing/state');
  const { handleFrames } = require('../src/f1timing/client');
  const lines = zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  const topics = {}; const problems = []; const saved = [];
  state.on('update', ({ topic }) => { topics[topic] = (topics[topic] || 0) + 1; });
  state.on('session:saved', ({ filename }) => saved.push(filename));
  state._schedulePersist = () => {};
  for (const { at, frame } of lines) {
    try { handleFrames(frame); } catch (error) { problems.push(`${new Date(at).toISOString()} ${error.message}: ${frame.slice(0, 160)}`); }
  }
  const order = Object.entries(state.timingData?.Lines || {}).filter(([, line]) => line.Position)
    .sort(([, a], [, b]) => Number(a.Position) - Number(b.Position)).map(([number]) => number);
  fs.rmSync(dir, { recursive: true, force: true });
  return {
    session: `${state.sessionInfo?.Meeting?.Name || '?'}, ${state.sessionInfo?.Name || '?'} (${state.sessionInfo?.SessionStatus || '?'})`,
    minutes: lines.length ? Math.round((lines.at(-1).at - lines[0].at) / 60_000) : 0, frames: lines.length, topics, drivers: Object.keys(state.driverList || {}).length, order, saved, problems
  };
}

module.exports = { replay };

if (require.main === module) {
  if (!process.argv[2]) { console.error('Usage: node tools/replay.js <recording.ndjson.gz>'); process.exit(2); }
  const report = replay(process.argv[2]);
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.problems.length || !report.order.length ? 1 : 0);
}
