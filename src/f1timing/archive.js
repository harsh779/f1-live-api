/**
 * Access to F1's static archive. Every archive request goes through here so
 * that a refusal is recorded once, reported on /status, and not hammered.
 */
const http = require('http');
const https = require('https');
const { LIVE_ORIGIN } = require('../config/endpoints');

const STATIC_BASE = `${LIVE_ORIGIN}/static`;
const BACKOFF_START_MS = 15 * 60 * 1000;
const BACKOFF_MAX_MS   = 6 * 60 * 60 * 1000;

class ArchiveUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ArchiveUnavailableError';
    this.status = 503;
  }
}

let health = { available: null, last_error: null, checked_at: null };
const refusals = new Map(); // caller -> { until, delay }

function httpsGet(url, { headers = {}, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = (url.startsWith('https:') ? https : http).get(url, { headers, timeout }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
  });
}

let transport = httpsGet;

// Storage answers 403 for a file that does not exist, so a 403 only means
// "access refused" on an index. A 401 always does.
function isRefusal(status, path) {
  return status === 401 || (status === 403 && /(^|\/)Index\.json$/.test(path));
}

async function fetchText(path, { caller = 'default', headers, timeout } = {}) {
  const refused = refusals.get(caller);
  if (refused && Date.now() < refused.until) {
    throw new ArchiveUnavailableError(`F1 archive refused access; next attempt after ${new Date(refused.until).toISOString()}`);
  }

  const { status, body } = await transport(`${STATIC_BASE}/${path}`, { headers, timeout });
  const checked_at = new Date().toISOString();

  if (isRefusal(status, path)) {
    const delay = Math.min(refused ? refused.delay * 2 : BACKOFF_START_MS, BACKOFF_MAX_MS);
    refusals.set(caller, { until: Date.now() + delay, delay });
    health = { available: false, last_error: `HTTP ${status} for ${path}`, checked_at };
    throw new ArchiveUnavailableError(`F1 archive refused access (HTTP ${status})`);
  }
  if (status !== 200) {
    const err = new Error(`HTTP ${status} for ${path}`);
    err.upstreamStatus = status;
    throw err;
  }

  refusals.delete(caller);
  health = { available: true, last_error: null, checked_at };
  return body.charCodeAt(0) === 0xFEFF ? body.slice(1) : body;
}

async function fetchJSON(path, options) {
  return JSON.parse(await fetchText(path, options));
}

const getHealth = () => ({ ...health });

/** Test seam. */
function _setTransport(fn) {
  transport = fn || httpsGet;
  refusals.clear();
  health = { available: null, last_error: null, checked_at: null };
}

module.exports = { fetchText, fetchJSON, getHealth, ArchiveUnavailableError, _setTransport };
