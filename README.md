# F1 Insights API

A self-sufficient Formula 1 live data API that connects **directly** to F1's own live timing infrastructure — no third-party data providers, no OpenF1, no Ergast. Every data point originates from the same feed that powers the official F1 app.

**In production** this service runs inside the [league app](https://github.com/harsh779/f1-predictor-league), on an internal address. It has no public instance. The examples below use a local one: `npm ci && npm start`.

---

## How It Works

The API connects to F1's SignalR WebSocket at `livetiming.formula1.com`, subscribes to 16 live topics, and deep-merges the differential patches into a running in-memory state. Compressed topics (`CarData.z`, `Position.z`) are decompressed on receipt using zlib.

**Resilience:**
- State is persisted to disk every 30 seconds (and to Turso every five minutes and at shutdown) and fully restored on restart — no data loss across deploys
- WebSocket reconnects automatically with exponential backoff (2s initial, 30s max)
- Session results are saved automatically when the feed signals `Finalised`, with duplicate-save prevention
- CORS enabled — accepts requests from any origin

**Subscribed topics:** `Heartbeat`, `CarData.z`, `Position.z`, `ExtrapolatedClock`, `TopThree`, `TimingStats`, `TimingAppData`, `WeatherData`, `TrackStatus`, `DriverList`, `RaceControlMessages`, `SessionInfo`, `SessionData`, `LapCount`, `TimingData`, `TeamRadio`

---

## Features

| Feature | Details |
|---------|---------|
| Live streaming | SSE at ~3.7 Hz, real-time push from SignalR WebSocket |
| Mini-sectors | Segment-level timing data — the colored blocks you see on F1 TV |
| Team radio | Audio file URLs for team radio messages during live sessions |
| Driver telemetry | Speed, RPM, gear, throttle, brake, DRS for all 22 cars in real time |
| Pit strategy | Stint tracking, tyre compounds, pit stop counts, in/out flags |
| Historical data | Full F1 archive access — every session back to 2018 |
| Session persistence | Results auto-saved with embedded driver info on session finalisation |
| Championship standings | Official Formula1.com rank/points enriched with Race-only wins and podiums |
| Season calendar | Read from F1.com, one season at a time, keyed by race slug |
| CSV export | Append `?format=csv` to any endpoint for CSV output |
| Rate limiting | 100 req/min per IP, 10 SSE connections/min (RateLimit-* headers) |
| Authentication | Optional API key via `x-api-key` header or `?api_key=` query param |
| Auto-documentation | `GET /` and `GET /docs` return full machine-readable endpoint reference |

---

## Recent fixes

- A restart can no longer replace a saved race with an empty or poorer copy (v4.0.0).
- Results are looked up by race slug and matched by date, so renumbered rounds cannot return the wrong Grand Prix (v4.0.0).
- Dynamic calendar data now comes from F1.com racing pages and the F1 live timing static index instead of static runtime schedule data.
- `GET /calendar` serves the dynamic calendar, and `POST /calendar/refresh` can refresh it on demand.
- Result backfill uses API timing rounds, so display rounds and F1 archive rounds can differ safely.
- Standings now fetch official rank and points from Formula1.com result tables.
- Driver wins, driver podiums, and constructor wins are Race-only enrichments, so Sprint results no longer inflate those stats.
- The Docker deploy now includes committed result archive seed files used by standings enrichment.
- See [API + App Ecosystem Flow](docs/ECOSYSTEM_FLOW.md) for the full Mermaid data-flow diagram.

---

## Quick Start

### Running Locally

**Prerequisites:** Node.js 22+

```bash
git clone https://github.com/harsh779/f1-live-api.git
cd f1-live-api
npm install
npm start
```

The API starts on `http://localhost:3000`. Set a custom port with the `PORT` environment variable:

```bash
PORT=8080 npm start
```

### Development Mode (auto-restart on file changes)

```bash
npm run dev
```

During an active F1 session the WebSocket connects automatically. Outside of sessions most endpoints return data from the last persisted state.

---

## Authentication

Authentication is **optional** — disabled by default when no keys are configured.

To enable it, set the `API_KEYS` environment variable with one or more comma-separated keys:

```bash
API_KEYS=key1,key2,key3 npm start
```

Pass your key with every request using either method:

```bash
# Header
curl -H "x-api-key: YOUR_KEY" http://localhost:3000/timing

# Query parameter
curl http://localhost:3000/timing?api_key=YOUR_KEY
```

| Status | Meaning |
|--------|---------|
| 401 | API key required but not provided |
| 403 | Invalid API key |

---

## Rate Limiting

All responses include standard rate limit headers:

| Header | Description |
|--------|-------------|
| `RateLimit-Limit` | Max requests allowed in window (100) |
| `RateLimit-Remaining` | Requests remaining in current window |
| `RateLimit-Reset` | Seconds until window resets |

| Limit | Scope |
|-------|-------|
| 100 req/min | All endpoints, per address, without a key |
| 10 connections/min | SSE stream endpoints, per address, without a key |
| `API_KEY_RATE_LIMIT` (1200) req/min | All endpoints, per API key. Streams get a quarter of it |

An app server that speaks for many users should send an API key. Without one, all of its users share a single visitor's allowance.

---

## CSV Export

Append `?format=csv` to any endpoint to get CSV output instead of JSON:

```bash
curl http://localhost:3000/timing?format=csv
curl http://localhost:3000/calendar?format=csv
curl http://localhost:3000/standings/drivers?format=csv
```

- Nested objects are flattened with `_` separators (e.g. `telemetry_speed`)
- Arrays are JSON-stringified in cells
- Response includes `Content-Type: text/csv` and `Content-Disposition: attachment` headers
- Falls back to JSON if no tabular data is detected

---

## Endpoints

### Discovery

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/` | API overview — name, version, features, and full endpoint reference |
| GET | `/docs` | Machine-readable API documentation (JSON) |

### Live Timing

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/status` | Connection status, session info, lap count, clock, track flags |
| GET | `/drivers` | All drivers — name, acronym, team, team colour, country code, headshot URL |
| GET | `/timing` | Full leaderboard — positions, gaps, sectors, mini-sectors, speed traps, tyres, telemetry |
| GET | `/timing/:number` | Single driver timing data |
| GET | `/weather` | Air temp, track temp, humidity, wind speed, rainfall |
| GET | `/track` | Track status and current flag |
| GET | `/race-control` | Race control messages — penalties, flags, notifications (newest first) |
| GET | `/car/:number` | Raw telemetry for one car (RPM, speed, gear, throttle, brake, DRS) |
| GET | `/snapshot` | Full raw dump of all 16 in-memory timing topics |

**Driver fields in `/timing` response:**

| Field | Description |
|-------|-------------|
| `position` | Current race/session position |
| `gap_to_leader` | Time gap to P1 |
| `interval` | Gap to car ahead |
| `last_lap_time` | Most recent lap time |
| `best_lap_time` | Session personal best |
| `last_lap_personal_best` | Boolean — was the last lap a personal best? |
| `last_lap_overall_best` | Boolean — was the last lap the overall fastest? |
| `tyre_compound` | Current tyre (SOFT, MEDIUM, HARD, INTERMEDIATE, WET) |
| `tyre_laps` | Laps completed on current tyre |
| `tyre_new` | Boolean — was the tyre new when fitted? |
| `stint_number` | Current stint number (counting from 1) |
| `in_pit` | Boolean — driver is in pit lane |
| `pit_out` | Boolean — driver has just exited pits |
| `retired` | Boolean — driver has retired from session |
| `stopped` | Boolean — driver is stationary |
| `knock_out` | Boolean — eliminated in qualifying (Q1/Q2) |
| `speed_traps` | Object with `i1`, `i2`, `fl`, `st` (intermediate 1, intermediate 2, finish line, speed trap) |
| `sectors[]` | Array of sector objects with `value`, `personal_best`, `overall_best`, `stopped`, and `segments[]` |
| `telemetry` | Embedded telemetry snapshot (rpm, speed, gear, throttle, brake, drs) |

### Pit Stops

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/pits` | All drivers' pit stop data — stint history, current tyre, in/out flags |
| GET | `/pits/:number` | Pit stops for a single driver |

Each driver includes:
- `total_stops` — number of pit stops made
- `pit_stops[]` — each stop with `stop_number`, `lap`, `compound`, `new_tyre`, `tyre_life`
- `current_stint` — compound, laps, whether the tyre is new
- `in_pit` / `pit_out` — real-time pit lane flags

### Team Radio

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/team-radio` | All team radio messages with audio URLs (newest first) |
| GET | `/team-radio/:number` | Team radio for a single driver |

Each message includes:
- `driver_number`, `name`, `acronym`, `team`
- `timestamp` — UTC time of the radio message
- `audio_url` — direct URL to the MP3 audio file on F1's CDN

> Team radio messages are captured live during sessions. No messages will appear outside of active sessions.

### Telemetry

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/telemetry` | Latest telemetry snapshot for all drivers |
| GET | `/telemetry/:number` | Latest telemetry for one driver |
| GET | `/telemetry/stream/all` | SSE — all 22 cars at ~3.7 Hz |
| GET | `/telemetry/stream/:number` | SSE — single driver telemetry at ~3.7 Hz |

**Telemetry fields:** `rpm`, `speed`, `gear`, `throttle` (0-100), `brake` (0/1), `drs`, `drs_label`

**DRS label values:**

| DRS Code | Label | Meaning |
|----------|-------|---------|
| 0 | `off` | DRS not available |
| 8 | `eligible` | DRS available but not activated |
| 10 | `on` | DRS primed |
| 12 | `active` | DRS flap open |

### SSE Streams

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/stream` | Every raw feed update as SSE |
| GET | `/stream?topic=CarData` | Filtered to a single topic |
| GET | `/stream/timing` | Full leaderboard pushed on every timing change |

All SSE endpoints send an initial `snapshot` event on connect, then push live `data` events.

### Calendar

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/calendar` | The full season with track facts and coordinates |
| POST | `/calendar/refresh` | Refresh now. At most one real refresh a minute |
| GET | `/calendar/next` | Next upcoming session with minute countdown, sprint flag, track info, and all weekend sessions |
| GET | `/calendar/current` | Active race weekend (4-hour buffer after final session) |
| GET | `/calendar/:round` | Details for a specific round number |

A race is identified by `season` and `slug`. `round` is only its place in the current calendar, and it can change when F1 adds or cancels a race. A refresh is all or nothing: if a race page cannot be read, that race keeps its last-good entry.

Each round includes:
- `season`, `slug` and `country_code` (ISO, lower case)
- Round number, name, country, circuit
- All session times (FP1, FP2, FP3, Qualifying, Sprint Qualifying, Sprint, Race)
- Sprint weekend detection (`has_sprint`)
- Track data — length, laps, corners, lap record, history
- Latitude and longitude coordinates

### Results & Standings

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/results?season=` | List saved session results of one season |
| GET | `/results/race/:slug?season=` | Every saved session of one race weekend. **Use this one for scoring** |
| GET | `/results/:filename` | Full result for a saved session (includes embedded driver info) |
| GET | `/results/round/:round?season=` | Sessions by F1's own meeting number, which can differ from the calendar round |
| GET | `/standings/drivers` | Driver championship standings |
| GET | `/standings/constructors` | Constructor championship standings |

Results are saved automatically when a session is finalised. A stored result is only replaced by one with at least as many classified drivers, on disk and in Turso. Each result includes:
- Full classification (position, gaps, best laps, laps completed)
- Tyre stint data (compounds, stint lengths, new/used)
- Speed trap data (I1, I2, FL, ST)
- Embedded driver map (name, acronym, team, team colour) for offline display
- Weather snapshot at time of save
- Fastest lap info

Filenames follow the pattern `2026_R01_Race.json` (validated against `^\d{4}_R\d{2}_\w+\.json$`).

Standings use this points system:
- **Race:** 25 / 18 / 15 / 12 / 10 / 8 / 6 / 4 / 2 / 1
- **Sprint:** 8 / 7 / 6 / 5 / 4 / 3 / 2 / 1
- There is no fastest lap point. F1 abolished it from 2025.

### Historical Data

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/history` | List available seasons from F1 archive |
| GET | `/history/:year` | List all meetings and sessions for a season |
| GET | `/history/session?path=...&topic=...` | Fetch archived session data by topic |

If F1 refuses the archive, these endpoints answer 503 and `/status` reports it under `archive`. The API then waits before asking again.

The history endpoints proxy the F1 static archive at `livetiming.formula1.com/static/`. Responses are cached in-memory with a 5-minute TTL. Path parameters are validated against `^[\w\-./]+$` to prevent traversal attacks. UTF-8 BOM is stripped automatically from F1's archive responses.

**Usage flow:**

```bash
# 1. List available seasons
curl http://localhost:3000/history
# Returns: { "years": [2026, 2025, ...] }

# 2. List meetings for a year
curl http://localhost:3000/history/2026
# Returns meetings with session paths

# 3. Fetch specific session data using the path from step 2
curl "http://localhost:3000/history/session?path=2026/2026-03-08_Australian_Grand_Prix/2026-03-07_Qualifying/&topic=TimingData"
```

**Available topics (14):** `SessionInfo`, `TimingData`, `TimingAppData`, `TimingStats`, `WeatherData`, `TrackStatus`, `RaceControlMessages`, `DriverList`, `LapCount`, `TopThree`, `TeamRadio`, `SessionData`, `ExtrapolatedClock`, `Heartbeat`

---

## Example Responses

### `GET /timing` (with mini-sectors)

```json
{
  "timestamp": "2026-03-16T14:32:01.000Z",
  "session": "Race",
  "drivers": [
    {
      "driver_number": "1",
      "name": "Lando Norris",
      "acronym": "NOR",
      "team": "McLaren",
      "team_colour": "F47600",
      "position": "1",
      "gap_to_leader": "0.000",
      "interval": "0.000",
      "last_lap_time": "1:21.456",
      "best_lap_time": "1:20.123",
      "last_lap_personal_best": true,
      "last_lap_overall_best": false,
      "sectors": [
        {
          "value": "23.145",
          "personal_best": true,
          "overall_best": false,
          "stopped": false,
          "segments": [
            { "index": 0, "status": 2051 },
            { "index": 1, "status": 2049 },
            { "index": 2, "status": 2064 }
          ]
        }
      ],
      "speed_traps": { "i1": "312", "i2": "298", "fl": "321", "st": "315" },
      "tyre_compound": "SOFT",
      "tyre_laps": 12,
      "tyre_new": true,
      "stint_number": 2,
      "in_pit": false,
      "pit_out": false,
      "retired": false,
      "stopped": false,
      "knock_out": false,
      "telemetry": {
        "rpm": 11823,
        "speed": 312,
        "gear": 8,
        "throttle": 98,
        "brake": 0,
        "drs": 12
      }
    }
  ]
}
```

**Mini-sector status codes:**

| Code | Meaning | F1 TV Color |
|------|---------|-------------|
| 0 | No data | Grey |
| 2048 | Completed | White |
| 2049 | Yellow (slower) | Yellow |
| 2051 | Personal best | Green |
| 2064 | Overall fastest | Purple |

### `GET /drivers`

```json
[
  {
    "driver_number": "1",
    "name": "Lando Norris",
    "acronym": "NOR",
    "team": "McLaren",
    "team_colour": "F47600",
    "country_code": "GBR",
    "headshot_url": "https://..."
  }
]
```

### `GET /pits/44`

```json
{
  "driver_number": "44",
  "name": "Lewis Hamilton",
  "acronym": "HAM",
  "team": "Ferrari",
  "in_pit": false,
  "pit_out": false,
  "total_stops": 2,
  "pit_stops": [
    { "stop_number": 1, "lap": 15, "compound": "MEDIUM", "new_tyre": true, "tyre_life": null },
    { "stop_number": 2, "lap": 38, "compound": "HARD", "new_tyre": true, "tyre_life": null }
  ],
  "current_stint": {
    "number": 3,
    "compound": "HARD",
    "new_tyre": true,
    "laps": 8
  }
}
```

### `GET /team-radio`

```json
{
  "timestamp": "2026-03-16T14:45:00.000Z",
  "session": "Race",
  "total": 12,
  "messages": [
    {
      "driver_number": "1",
      "name": "Lando Norris",
      "acronym": "NOR",
      "team": "McLaren",
      "timestamp": "2026-03-16T14:44:30.000Z",
      "audio_url": "https://livetiming.formula1.com/static/2026/..."
    }
  ]
}
```

### `GET /telemetry/44`

```json
{
  "driver_number": "44",
  "name": "Lewis Hamilton",
  "acronym": "HAM",
  "team": "Ferrari",
  "team_colour": "ED1131",
  "telemetry": {
    "timestamp": "2026-03-16T14:32:01.123Z",
    "rpm": 11823,
    "speed": 312,
    "gear": 8,
    "throttle": 98,
    "brake": 0,
    "drs": 12,
    "drs_label": "active"
  }
}
```

### `GET /calendar/next`

```json
{
  "round": 2,
  "name": "Chinese Grand Prix",
  "country": "China",
  "circuit": "Shanghai International Circuit",
  "session": "Race",
  "time": "2026-03-22T07:00:00Z",
  "minutes_away": 1440,
  "has_sprint": true,
  "all_sessions": { "fp1": "...", "sprint_qualifying": "...", "sprint": "...", "qualifying": "...", "race": "..." },
  "track": { "length": "5.451 km", "laps": 56, "corners": 16 }
}
```

### `GET /history/2026`

```json
{
  "year": 2026,
  "total": 3,
  "meetings": [
    {
      "key": 1234,
      "name": "Australian Grand Prix",
      "location": "Melbourne",
      "country": "Australia",
      "sessions": [
        {
          "key": 5678,
          "name": "Qualifying",
          "type": "Qualifying",
          "path": "2026/2026-03-08_Australian_Grand_Prix/2026-03-07_Qualifying/",
          "start_date": "2026-03-07T06:00:00",
          "end_date": "2026-03-07T07:00:00"
        }
      ]
    }
  ],
  "usage": "Use session path with GET /history/session?path=<path>&topic=TimingData"
}
```

---

## Connecting to SSE Streams

### Browser / JavaScript

```js
const es = new EventSource('http://localhost:3000/telemetry/stream/44');

es.addEventListener('snapshot', e => {
  const data = JSON.parse(e.data);
  console.log('Initial state:', data);
});

es.onmessage = e => {
  const data = JSON.parse(e.data);
  console.log('Live update:', data);
};
```

### Python

```python
import requests

response = requests.get(
    'http://localhost:3000/telemetry/stream/all',
    stream=True
)

for line in response.iter_lines():
    if line:
        decoded = line.decode('utf-8')
        if decoded.startswith('data: '):
            data = decoded[6:]
            print(data)
```

### curl

```bash
curl -N http://localhost:3000/stream/timing
```

---

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | Server port |
| `HOST` | *(all addresses)* | Limits who can connect, for example `127.0.0.1` when the app runs this service itself |
| `F1_SEASON` | `2026` | The season to serve. Set it to `2027` to roll over |
| `API_KEYS` | *(none)* | Comma-separated API keys. Auth is disabled when unset |
| `API_KEY_RATE_LIMIT` | `1200` | Requests per minute for each API key |
| `TRUST_PROXY` | *(off)* | Number of proxies in front of the API. Set it on any host that adds `X-Forwarded-For`, or all visitors look like one address |
| `DATA_DIR` | `src/data` | Where results, calendar and live state are kept |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | *(none)* | Durable copy. Needed on any host with a temporary disk |
| `F1_PROXY_URL` | *(none)* | HTTP CONNECT proxy for the live connection. Not used in production |

Formula 1 refuses some hosting companies with status 403. On 22 December 2026 it accepted Render and refused Northflank.

---

## Data Freshness

| Data | Update Rate |
|------|-------------|
| Telemetry (speed, RPM, gear, throttle, brake, DRS) | ~3.7 Hz during session |
| Car positions | ~3.7 Hz during session |
| Timing / gaps / sectors / mini-sectors | ~1 Hz during session |
| Team radio | As transmitted |
| Weather | Every few minutes |
| Race control messages | As issued |
| Pit stops | On each stint change |
| Standings | After each finalised race/sprint |
| Calendar | Refreshed every 15 minutes |
| Historical data | Cached 5 min from F1 archive |

---

## Development

```bash
npm ci
npm test   # syntax check and behaviour tests, no network needed
```

GitHub Actions runs the same tests and a package audit on every push and pull request.

---

## Stack

- **Runtime:** Node.js 22+
- **Framework:** Express 5
- **WebSocket:** `ws`
- **Rate Limiting:** `express-rate-limit`
- **Decompression:** Node.js built-in `zlib`
- **Logging:** `morgan`
- **No third-party F1 data APIs**

---

## Author

**harsh779**
