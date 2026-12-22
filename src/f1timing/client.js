const http       = require('http');
const https      = require('https');
const net        = require('net');
const WebSocket  = require('ws');
const { decompress } = require('./decompress');
const { LIVE_ORIGIN } = require('../config/endpoints');
const state = require('./state');
const { createRecorder } = require('./recorder');
const { recordings } = require('./persistence');

const ORIGIN     = new URL(LIVE_ORIGIN);
const PORT       = Number(ORIGIN.port) || (ORIGIN.protocol === 'https:' ? 443 : 80);
const transport  = ORIGIN.protocol === 'https:' ? https : http;
const HUB_PATH   = '/signalrcore';
const RECORD_SEP = '\x1e';

// Optional HTTP CONNECT proxy (residential IP to bypass CloudFront WAF).
// Set F1_PROXY_URL=http://user:pass@host:port in env.
const PROXY_URL = process.env.F1_PROXY_URL ? new URL(process.env.F1_PROXY_URL) : null;

function buildTunnel(targetHost, targetPort) {
  return new Promise((resolve, reject) => {
    const proxyPort = parseInt(PROXY_URL.port) || 80;
    const conn = net.createConnection(proxyPort, PROXY_URL.hostname, () => {
      const auth = PROXY_URL.username
        ? `Proxy-Authorization: Basic ${Buffer.from(`${PROXY_URL.username}:${PROXY_URL.password}`).toString('base64')}\r\n`
        : '';
      conn.write(`CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\n${auth}\r\n`);
    });
    let buf = '';
    conn.on('data', chunk => {
      buf += chunk.toString();
      if (buf.includes('\r\n\r\n')) {
        if (buf.startsWith('HTTP/1.1 200') || buf.startsWith('HTTP/1.0 200')) {
          conn.removeAllListeners('data');
          resolve(conn);
        } else {
          reject(new Error(`Proxy CONNECT failed: ${buf.split('\r\n')[0]}`));
        }
      }
    });
    conn.on('error', reject);
    conn.setTimeout(10000, () => reject(new Error('Proxy CONNECT timeout')));
  });
}

const TOPICS = [
  'Heartbeat',
  'CarData.z',
  'Position.z',
  'ExtrapolatedClock',
  'TopThree',
  'TimingStats',
  'TimingAppData',
  'WeatherData',
  'TrackStatus',
  'DriverList',
  'RaceControlMessages',
  'SessionInfo',
  'SessionData',
  'LapCount',
  'TimingData',
  'TeamRadio',
  'AudioStreams',
  'ContentStreams',
];

const BASE_HEADERS = {
  'User-Agent':      'BestHTTP',
  'Accept-Encoding': 'gzip, identity',
  'Accept':          'application/json, text/plain, */*',
  'Origin':          'https://www.formula1.com',
};

const recorder = createRecorder({ state, store: recordings });
let recorderTimer  = null;
/**
 * A connection can stay open and still be dead. F1 says something at least every 16 seconds, even
 * between sessions (measured on 22 December 2026), and several times a second during one.
 */
const LIMITS = {
  silentMs: 40_000,       // between sessions: two missed pings
  liveSilentMs: 12_000,   // during a session
  timingSilentMs: 45_000, // other topics arrive, but no timing
  checkMs: 2000,
  handshakeMs: 10_000,    // opening the connection
  firstRetryMs: 2000,
};
let limits         = LIMITS;
let watchdog       = null;
// Monotonic, so that a corrected system clock cannot trigger or hide anything.
let lastMessageAt  = 0;
let lastTimingAt   = 0;
let ws             = null;
let reconnectTimer = null;
let reconnectDelay = 2000;
let stopped        = false;
let pingTimer      = null;

// ── Helpers ───────────────────────────────────────────────────────────────────
function parseCookies(rawHeaders) {
  const setCookies = rawHeaders['set-cookie'] || [];
  return setCookies.map(c => c.split(';')[0]).join('; ');
}

// ── Negotiate (SignalR Core) ──────────────────────────────────────────────────
async function negotiate() {
  const body = JSON.stringify({});
  const options = {
    hostname: ORIGIN.hostname,
    port:     PORT,
    path:     `${HUB_PATH}/negotiate?negotiateVersion=1`,
    method:   'POST',
    timeout:  15000,
    headers: {
      ...BASE_HEADERS,
      'Content-Type':   'application/json',
      'Content-Length': Buffer.byteLength(body),
    },
  };

  if (PROXY_URL) {
    options.socket = await buildTunnel(ORIGIN.hostname, PORT);
    options.agent  = false;
  }

  return new Promise((resolve, reject) => {
    const req = transport.request(options, (res) => {
      let data = '';
      res.on('data', c => (data += c));
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`Negotiate HTTP ${res.statusCode}: ${data}`));
        try {
          const parsed  = JSON.parse(data);
          const cookies = parseCookies(res.headers);
          resolve({ ...parsed, _cookies: cookies });
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Negotiate timeout')));
    req.write(body);
    req.end();
  });
}

// ── Message helpers (SignalR Core: \x1e-delimited JSON frames) ───────────────
function sendFrame(data) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data) + RECORD_SEP);
  }
}

/** Topics ending in .z are compressed. Returns [clean topic name, decoded data]. */
function decodeTopic(topic, data) {
  return topic.endsWith('.z') ? [topic.slice(0, -2), decompress(data)] : [topic, data];
}

let lastInvocation = 0;

/** Ask for every topic. F1 answers with the complete current state. */
function subscribe() {
  sendFrame({ type: 1, invocationId: String(++lastInvocation), target: 'Subscribe', arguments: [TOPICS] });
}

state.on('snapshot:wanted', () => { if (state.connected) subscribe(); });

function processFeedMessage(rawTopic, rawData) {
  const [topic, data] = decodeTopic(rawTopic, rawData);
  if (topic === 'TimingData') lastTimingAt = performance.now();
  if (data != null) state.applyUpdate(topic, data);
}

function handleFrames(raw) {
  const frames = raw.split(RECORD_SEP).filter(f => f.trim());
  for (const frame of frames) {
    recorder.frame(frame);
    let msg;
    try { msg = JSON.parse(frame); } catch { continue; }

    switch (msg.type) {
      case 1: // Invocation from server
        if (msg.target === 'feed' && Array.isArray(msg.arguments) && msg.arguments.length >= 2) {
          processFeedMessage(msg.arguments[0], msg.arguments[1]);
        }
        break;
      case 3: // Completion of our Subscribe call: the full state of every topic. Subscribe is the only call we make.
        if (msg.error) console.error('[F1] Subscribe failed:', msg.error);
        if (msg.result && typeof msg.result === 'object') {
          state.applySnapshot(Object.fromEntries(
            Object.entries(msg.result).map(([topic, data]) => decodeTopic(topic, data))
          ));
        }
        break;
      case 6: // Ping — reply with pong
        sendFrame({ type: 6 });
        break;
      case 7: // Close
        console.warn('[F1] Server requested close');
        break;
    }
  }
}

// ── Watchdog ─────────────────────────────────────────────────────────────────
function watch() {
  if (!ws) return;
  const now = performance.now();
  const status = state.sessionInfo?.SessionStatus;
  const live = state.connected && (status === 'Started' || status === 'Aborted');
  const silent = now - lastMessageAt;
  if (silent > (live ? limits.liveSilentMs : limits.silentMs)) {
    console.warn(`[F1] Nothing received for ${Math.round(silent / 1000)} s. Connecting again.`);
    reconnectDelay = limits.firstRetryMs;
    ws.terminate(); // its close event starts the next attempt
    return;
  }
  // Cars can stand still during a stoppage, so a missing lap is only certain in a complete state. Asking costs nothing.
  if (state.connected && status === 'Started' && now - lastTimingAt > limits.timingSilentMs) {
    console.warn('[F1] No timing for a while. Asking for the complete state.');
    lastTimingAt = now;
    subscribe();
  }
}

// ── Connect ──────────────────────────────────────────────────────────────────
async function connect() {
  if (stopped) return;

  let negotiation;
  try {
    console.log('[F1] Negotiating (SignalR Core)...');
    state.markConnectionPhase('negotiating', {
      attempts: (state.connectionDiagnostics?.attempts || 0) + 1,
      last_error: null,
      last_error_at: null,
    });
    negotiation = await negotiate();
    console.log(`[F1] Connection ID: ${negotiation.connectionId}`);
  } catch (err) {
    console.error('[F1] Negotiate failed:', err.message);
    state.markConnectionPhase('negotiate_failed', {
      last_error: err.message,
      last_error_at: new Date().toISOString(),
    });
    scheduleReconnect();
    return;
  }

  const token   = negotiation.connectionToken || negotiation.connectionId;
  const cookies = negotiation._cookies;
  const wsUrl   = `${ORIGIN.protocol === 'https:' ? 'wss' : 'ws'}://${ORIGIN.host}${HUB_PATH}?id=${encodeURIComponent(token)}`;

  // Forward AWSALB/AWSALBCORS sticky-session cookies from negotiate so the
  // WebSocket upgrade lands on the SAME backend instance that issued the
  // connection ID. Without this the hub returns 404 "No Connection with that ID".
  const wsHeaders = {
    'User-Agent': 'BestHTTP',
    'Origin':     'https://www.formula1.com',
    ...(cookies ? { Cookie: cookies } : {}),
  };

  let wsOptions = { headers: wsHeaders, handshakeTimeout: limits.handshakeMs };
  if (PROXY_URL) {
    try {
      wsOptions.socket = await buildTunnel(ORIGIN.hostname, PORT);
    } catch (err) {
      console.error('[F1] Proxy tunnel failed:', err.message);
      scheduleReconnect();
      return;
    }
  }
  if (stopped) return;
  ws = new WebSocket(wsUrl, wsOptions);
  lastMessageAt = performance.now();

  let handshakeDone = false;

  ws.on('open', () => {
    console.log('[F1] WebSocket connected');
    state.markConnectionPhase('websocket_connected', {
      last_connected_at: new Date().toISOString(),
      last_error: null,
      last_error_at: null,
    });

    // SignalR Core requires an in-band JSON handshake before any invocation
    ws.send(JSON.stringify({ protocol: 'json', version: 1 }) + RECORD_SEP);
  });

  ws.on('message', (data) => {
    lastMessageAt = performance.now();
    const raw = data.toString();

    if (!handshakeDone) {
      handshakeDone = true;
      const frames = raw.split(RECORD_SEP).filter(f => f.trim());
      let handshake = {};
      try { handshake = JSON.parse(frames[0]); } catch { /* empty body = ok */ }
      if (handshake.error) {
        console.error('[F1] Handshake error:', handshake.error);
        state.markConnectionPhase('handshake_failed', {
          last_error: handshake.error,
          last_error_at: new Date().toISOString(),
        });
        ws.terminate();
        return;
      }
      console.log('[F1] Handshake complete');

      subscribe();
      console.log(`[F1] Subscribed to ${TOPICS.length} topics`);

      // Only a working feed resets the waiting time, not a connection that opens and dies.
      reconnectDelay = limits.firstRetryMs;
      lastTimingAt = performance.now();
      state.connected = true;
      state.emit('connected');

      // Keepalive ping every 15s (SignalR Core closes idle connections)
      pingTimer = setInterval(() => sendFrame({ type: 6 }), 15000);

      // Process any feed frames bundled in the same packet as the handshake reply
      if (frames.length > 1) handleFrames(frames.slice(1).join(RECORD_SEP) + RECORD_SEP);
      return;
    }

    handleFrames(raw);
  });

  ws.on('close', (code, reason) => {
    state.connected = false;
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    const reasonText = reason ? reason.toString() : 'no reason';
    console.warn(`[F1] Disconnected (${code}): ${reasonText}`);
    state.markConnectionPhase('websocket_disconnected', {
      last_disconnected_at: new Date().toISOString(),
      last_close_code: code,
      last_close_reason: reasonText,
    });
    state.emit('disconnected');
    scheduleReconnect();
  });

  ws.on('error', err => {
    console.error('[F1] WS error:', err.message);
    state.markConnectionPhase('websocket_error', {
      last_error: err.message,
      last_error_at: new Date().toISOString(),
    });
  });
}

// ── Reconnect with exponential backoff ───────────────────────────────────────
function scheduleReconnect() {
  if (stopped || reconnectTimer) return;
  console.log(`[F1] Reconnecting in ${reconnectDelay / 1000}s...`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    reconnectDelay = Math.min(reconnectDelay * 2, 30000);
    connect();
  }, reconnectDelay);
}

function start(options = {}) {
  limits = { ...LIMITS, ...options };
  reconnectDelay = limits.firstRetryMs;
  if (PROXY_URL) console.log(`[F1] Proxy enabled: ${PROXY_URL.hostname}:${PROXY_URL.port}`);
  stopped = false;
  watchdog = setInterval(watch, limits.checkMs);
  recorderTimer = setInterval(() => recorder.tick().catch(error => console.warn('[RECORDER]', error.message)), 5000);
  connect();
}

/** Resolves when the running recording is stored. */
function stop() {
  stopped = true;
  clearInterval(recorderTimer);
  clearInterval(watchdog);
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (pingTimer)      { clearInterval(pingTimer);     pingTimer = null; }
  if (ws)             { ws.terminate(); ws = null; }
  state.connected = false;
  return recorder.end().catch(() => {});
}

module.exports = { start, stop, handleFrames };
