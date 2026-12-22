/**
 * A stand-in for Formula 1: the SignalR hub, the formula1.com calendar pages and
 * the (refusing) static archive, on one local port. The caller drives the
 * weekend step by step, so a test decides exactly when things happen and break.
 *
 * Updates have the shapes F1 uses: a full snapshot with real arrays, then small
 * patches in which arrays appear as objects keyed by index.
 */
const http = require('http');
const zlib = require('zlib');
const { WebSocketServer } = require('ws');

const SEP = '\x1e';
const PAGE_NAMES = {
  fp1: 'Practice 1', fp2: 'Practice 2', fp3: 'Practice 3', sprint_qualifying: 'Sprint Qualifying', sprint: 'Sprint', qualifying: 'Qualifying', race: 'Race',
};
const deflate = value => zlib.deflateRawSync(JSON.stringify(value)).toString('base64');
const clone = value => JSON.parse(JSON.stringify(value));

/** What a client that merges correctly would hold. Kept apart from the code under test. */
function patch(target, change) {
  if (change === null || typeof change !== 'object' || Array.isArray(change)) return change;
  const base = target && typeof target === 'object' ? target : {};
  for (const [key, value] of Object.entries(change)) base[key] = patch(base[key], value);
  return base;
}

class Simulator {
  constructor({ season, races }) {
    this.season = season;
    this.races = races; // [{slug, name, sessions}]
    this.topics = {};
    this.sockets = new Set();
    this.accepting = true;
    this.brokenPages = new Set();
    this.partialPages = new Map(); // slug -> session keys the page leaves out
    this.connections = 0;
    this.unanswered = [];
    this.hanging = 0; // connections to leave without any answer
    this.sessionKey = 9000;
  }

  // ── Serving ────────────────────────────────────────────────────────────────

  async listen(port) {
    this.server = http.createServer((req, res) => this.#serve(req, res));
    const hub = new WebSocketServer({ noServer: true });
    this.server.on('upgrade', (req, socket, head) => {
      if (!this.accepting) return socket.destroy();
      if (this.hanging > 0) { this.hanging -= 1; this.connections += 1; socket.on('error', () => {}); this.unanswered.push(socket); return undefined; }
      hub.handleUpgrade(req, socket, head, ws => this.#accept(ws));
    });
    // F1 pings when it has nothing to say: a message at least every 16 seconds, measured on 22 December 2026.
    this.pings = setInterval(() => this.sockets.forEach(ws => ws.send(JSON.stringify({ type: 6 }) + SEP)), 5000);
    await new Promise(resolve => this.server.listen(port, '127.0.0.1', resolve));
  }

  close() {
    clearInterval(this.pings);
    this.frozen?.forEach(ws => ws.terminate());
    this.unanswered.forEach(socket => socket.destroy());
    this.sockets.forEach(ws => ws.terminate());
    return new Promise(resolve => { this.server.close(resolve); this.server.closeAllConnections(); });
  }

  #serve(req, res) {
    const { pathname } = new URL(req.url, 'http://sim');
    const send = (status, body, type = 'text/html') => { res.writeHead(status, { 'content-type': type }); res.end(body); };
    if (pathname === '/signalrcore/negotiate') {
      if (!this.accepting) return send(503, 'down');
      return send(200, JSON.stringify({ connectionId: 'sim', connectionToken: 'sim' }), 'application/json');
    }
    if (pathname.startsWith('/static/')) return send(401, 'refused');
    const base = `/en/racing/${this.season}`;
    if (pathname === base) return send(200, this.races.map(race => `<a href="${base}/${race.slug}">x</a>`).join(''));
    const race = this.races.find(item => pathname === `${base}/${item.slug}`);
    if (!race) return send(404, 'not found');
    if (this.brokenPages.has(race.slug)) return send(503, 'broken');
    const event = {
      '@type': 'SportsEvent', name: race.name, location: { name: race.name, address: race.name },
      subEvent: Object.entries(race.sessions).filter(([key]) => !this.partialPages.get(race.slug)?.includes(key)).map(([key, time]) => ({ name: `${PAGE_NAMES[key]} - ${race.name}`, startDate: time })),
    };
    return send(200, `<script type="application/ld+json">${JSON.stringify(event)}</script>`);
  }

  #accept(ws) {
    this.connections += 1;
    let ready = false;
    ws.on('message', raw => {
      for (const frame of raw.toString().split(SEP).filter(Boolean)) {
        const message = JSON.parse(frame);
        if (!ready) { ready = true; ws.send(`{}${SEP}`); continue; }
        if (message.target === 'Subscribe') {
          // F1 does not promise an order. SessionInfo before the timing is the harmful one.
          const { SessionInfo, ...rest } = this.topics;
          const result = clone({ SessionInfo, ...rest });
          ws.send(JSON.stringify({ type: 3, invocationId: message.invocationId, result }) + SEP);
          this.sockets.add(ws);
        }
      }
    });
    ws.on('close', () => this.sockets.delete(ws));
    ws.on('error', () => {});
  }

  send(topic, change) {
    this.topics[topic] = patch(this.topics[topic], clone(change));
    const frame = JSON.stringify({ type: 1, target: 'feed', arguments: [topic, change, new Date().toISOString()] }) + SEP;
    this.sockets.forEach(ws => ws.send(frame));
  }

  /** Cut every connection. With stayDown, new ones are refused until up(). */
  drop({ stayDown = false } = {}) {
    this.accepting = !stayDown;
    this.sockets.forEach(ws => ws.terminate());
  }

  up() { this.accepting = true; }

  /** The connections stay open, but nothing arrives any more. New connections work. */
  freeze() {
    this.frozen = [...(this.frozen || []), ...this.sockets];
    this.sockets.clear();
  }

  // ── The weekend ────────────────────────────────────────────────────────────

  /**
   * Load a session. `result` is a saved result file of f1-live-api and decides
   * how the session will end. `order` is the order it starts in and `gridPos` the
   * official starting places by car number (default: the same order).
   * With `lateInfo`, F1 announces the new session after its first timing data.
   */
  startSession(race, key, result, { order: grid, gridPos = {}, lateInfo = false } = {}) {
    const name = PAGE_NAMES[key];
    const start = new Date(race.sessions[key]);
    const drivers = Object.entries(result.drivers);
    this.current = { result, laps: 0 };
    this.sessionKey += 1;
    // F1 sends local time and an offset. Two hours ahead of UTC here.
    const local = new Date(start.getTime() + 2 * 3600e3).toISOString().slice(0, 19);
    const day = local.slice(0, 10);
    const order = grid || drivers.map(([num]) => num);
    this.topics = {
      Heartbeat: { Utc: new Date().toISOString() },
      TrackStatus: { Status: '1', Message: 'AllClear' },
      ExtrapolatedClock: { Utc: new Date().toISOString(), Remaining: '01:30:00', Extrapolating: false },
      WeatherData: { AirTemp: '21.5', TrackTemp: '33.1', Humidity: '48.0', WindSpeed: '2.5', Rainfall: '0' },
      LapCount: { CurrentLap: 1, TotalLaps: 56 },
      RaceControlMessages: { Messages: [] },
      TeamRadio: { Captures: [] },
      DriverList: Object.fromEntries(drivers.map(([num, info]) => {
        const [first, ...last] = info.name.split(' ');
        return [num, {
          RacingNumber: num, FirstName: first, LastName: last.join(' '), FullName: `${first} ${last.join(' ').toUpperCase()}`,
          Tla: info.acronym, TeamName: info.team, TeamColour: String(info.team_color || '').replace('#', ''),
        }];
      })),
      TimingData: {
        Lines: Object.fromEntries(order.map((num, index) => [num, {
          RacingNumber: num, Position: String(index + 1), Line: index + 1, NumberOfLaps: 0, InPit: false, PitOut: false, Retired: false, Stopped: false,
          GapToLeader: '', IntervalToPositionAhead: { Value: '' },
          Sectors: [0, 1, 2].map(() => ({ Value: '', Segments: [{ Status: 0 }, { Status: 0 }] })),
          BestLapTime: { Value: '' }, LastLapTime: { Value: '' },
        }])),
      },
      TimingAppData: { Lines: Object.fromEntries(drivers.map(([num]) => [num, {
        Stints: [{ Compound: 'MEDIUM', New: 'true', TotalLaps: 0 }],
        ...(['race', 'sprint'].includes(key) && { GridPos: String(gridPos[num] ?? order.indexOf(num) + 1) }),
      }])) },
      TimingStats: { Lines: Object.fromEntries(drivers.map(([num]) => [num, { PersonalBestLapTime: { Value: '' }, BestSectors: [{}, {}, {}], BestSpeeds: {} }])) },
      SessionInfo: {
        Meeting: { Key: 5000 + this.races.indexOf(race), Name: race.name, Number: this.races.indexOf(race) + 3, Location: race.name, Country: { Name: 'Simulated' }, Circuit: { ShortName: race.name } },
        SessionStatus: 'Inactive', Key: this.sessionKey, Type: { race: 'Race', sprint: 'Race', qualifying: 'Qualifying', sprint_qualifying: 'Qualifying' }[key] || 'Practice',
        Name: name, StartDate: local, EndDate: local, GmtOffset: '02:00:00', Path: `${this.season}/${day}_Sim/${day}_${name.replace(/ /g, '_')}/`,
      },
    };
    // F1 replaces every topic when a session starts. SessionInfo carries the new key.
    const { SessionInfo, ...rest } = clone(this.topics);
    const messages = [['SessionInfo', SessionInfo], ...Object.entries(rest)];
    if (lateInfo) {
      messages.push(messages.shift());
      // The worst case: nothing in the early timing shows that it is a new session.
      Object.values(rest.TimingData.Lines).forEach(line => { delete line.NumberOfLaps; });
    }
    this.sockets.forEach(ws => messages.forEach(([topic, data]) =>
      ws.send(JSON.stringify({ type: 1, target: 'feed', arguments: [topic, data, ''] }) + SEP)));
  }

  status(SessionStatus) { this.send('SessionInfo', { SessionStatus }); }

  control(Message, extra = {}) {
    const index = this.topics.RaceControlMessages.Messages.length;
    this.send('RaceControlMessages', { Messages: { [index]: { Utc: new Date().toISOString().slice(0, 19), Category: 'Other', Message, ...extra } } });
  }

  radio(num) {
    const index = this.topics.TeamRadio.Captures.length;
    this.send('TeamRadio', { Captures: { [index]: { Utc: new Date().toISOString(), RacingNumber: num, Path: `TeamRadio/${num}_${index}.mp3` } } });
  }

  track(Status, Message) { this.send('TrackStatus', { Status, Message }); }

  /** One lap of small updates, sector by sector, with places changing on the way. */
  lap() {
    const { result } = this.current;
    this.current.laps += 1;
    const { laps } = this.current;
    const running = Object.entries(this.topics.TimingData.Lines).filter(([, line]) => !line.Retired).sort((a, b) => a[1].Line - b[1].Line).map(([num]) => num);
    for (let sector = 0; sector < 3; sector += 1) {
      this.send('TimingData', { Lines: Object.fromEntries(running.map((num, i) => [num, { Sectors: { [sector]: { Value: `${28 + sector}.${100 + i}`, Segments: { 1: { Status: 2049 } } } } }])) });
    }
    const swap = laps % (running.length - 1);
    [running[swap], running[swap + 1]] = [running[swap + 1], running[swap]];
    this.send('TimingData', { Lines: Object.fromEntries(running.map((num, i) => [num, {
      Position: String(i + 1), Line: i + 1, NumberOfLaps: laps, GapToLeader: i ? `+${i}.500` : '', IntervalToPositionAhead: { Value: i ? '+0.500' : '' }, LastLapTime: { Value: `1:3${i % 10}.000` },
    }])) });
    this.send('TimingAppData', { Lines: Object.fromEntries(running.map(num => [num, { Stints: { 0: { TotalLaps: laps } } }])) });
    this.send('LapCount', { CurrentLap: laps });
    const Cars = Object.fromEntries(Object.keys(result.drivers).map(num => [num, { Channels: { 0: 11000, 2: 300, 3: 8, 4: 100, 5: 0, 45: 8 } }]));
    const frame = JSON.stringify({ type: 1, target: 'feed', arguments: ['CarData.z', deflate({ Entries: [{ Utc: new Date().toISOString(), Cars }] }), ''] }) + SEP;
    this.sockets.forEach(ws => ws.send(frame));
  }

  /** The stewards swap two finishers after the session is over. */
  correct(first, second) {
    const lines = this.topics.TimingData.Lines;
    const [a, b] = [lines[first], lines[second]];
    const change = { [first]: { Position: b.Position, Line: b.Line }, [second]: { Position: a.Position, Line: a.Line } };
    this.send('TimingData', { Lines: change });
  }

  /** Everyone crosses the line in the order of the result this session is based on. */
  finish() {
    const { results } = this.current.result;
    this.send('TimingData', { Lines: Object.fromEntries(results.map(row => [row.driver_number, {
      Position: String(row.position), Line: row.position, NumberOfLaps: row.laps_completed || 0, GapToLeader: row.gap_to_leader || '',
      IntervalToPositionAhead: { Value: row.interval || '' }, Retired: Boolean(row.retired), Stopped: Boolean(row.stopped), BestLapTime: { Value: row.best_lap_time || '' },
    }])) });
    this.send('TimingStats', { Lines: Object.fromEntries(results.map(row => [row.driver_number, { PersonalBestLapTime: { Value: row.best_lap_time || '', Lap: row.best_lap_number || 1 } }])) });
  }
}

module.exports = { Simulator };
