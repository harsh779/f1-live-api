const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { useTempDataDir } = require('./helpers');

useTempDataDir();
const PORT = 4790;
process.env.F1_LIVE_ORIGIN = `http://127.0.0.1:${PORT}`;
const { Simulator } = require('../tools/simulator/simulator');
const state = require('../src/f1timing/state');
const client = require('../src/f1timing/client');

const race = { slug: 'x', name: 'Test Grand Prix', sessions: { race: '2027-03-14T15:00:00.000Z' } };
const file = fs.readdirSync(path.join(__dirname, '../src/data/results')).find(name => /_Race\.json$/.test(name));
const result = JSON.parse(fs.readFileSync(path.join(__dirname, '../src/data/results', file), 'utf8'));
const FAST = { silentMs: 1500, liveSilentMs: 500, timingSilentMs: 700, checkMs: 50, handshakeMs: 400, firstRetryMs: 50 };
async function until(what, check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end;) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Timed out waiting for ${what}`);
}

test('live timing recovers by itself', async t => {
  const sim = new Simulator({ season: 2027, races: [race] });
  await sim.listen(PORT);
  t.after(async () => { await client.stop(); await sim.close(); });
  const laps = () => Object.values(state.timingData?.Lines || {})[0]?.NumberOfLaps;

  await t.test('a connection that never answers is given up', async () => {
    sim.hanging = 1;
    sim.startSession(race, 'race', result); sim.status('Started');
    client.start(FAST);
    await until('a second attempt', () => sim.sockets.size === 1);
    assert.equal(sim.connections, 2);
  });

  await t.test('an open connection without any message is replaced, and nothing is missed', async () => {
    const alive = setInterval(() => sim.send('Heartbeat', { Utc: 'x' }), 100);
    t.after(() => clearInterval(alive));
    sim.lap(); await until('lap 1', () => laps() === 1);
    sim.freeze();
    sim.lap(); sim.lap();
    await until('a new connection', () => sim.sockets.size === 1);
    await until('lap 3 from the new connection', () => laps() === 3);
  });

  await t.test('when only the timing stops, the complete state is asked for again', async () => {
    const [num] = Object.keys(sim.topics.TimingData.Lines);
    const connections = sim.connections;
    sim.topics.TimingData.Lines[num].NumberOfLaps = 9; // F1 has it, but never sent it
    await until('the missed lap', () => state.timingData.Lines[num].NumberOfLaps === 9);
    assert.equal(sim.connections, connections, 'on the same connection');
  });

  await t.test('a quiet but healthy connection is left alone', async () => {
    sim.status('Finalised');
    const connections = sim.connections;
    await new Promise(resolve => setTimeout(resolve, 1000));
    assert.equal(sim.connections, connections);
  });
});
