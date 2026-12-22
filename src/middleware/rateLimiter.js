const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

const ANONYMOUS_LIMIT     = 100;
const ANONYMOUS_SSE_LIMIT = 10;

function keyLimit() {
  const value = Number(process.env.API_KEY_RATE_LIMIT);
  return Number.isInteger(value) && value > 0 ? value : 1200;
}

/**
 * A caller with a valid key is counted by key. Everyone else is counted by
 * address. One app server speaks for all of its players, so it needs its own
 * allowance and not the one meant for a single visitor.
 */
const common = {
  windowMs: 60 * 1000,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: req => (req.apiClient ? `key:${req.apiClient}` : ipKeyGenerator(req.ip)),
};

const createGlobalLimiter = () => rateLimit({
  ...common,
  limit: req => (req.apiClient ? keyLimit() : ANONYMOUS_LIMIT),
  message: { error: `Too many requests. The limit is ${ANONYMOUS_LIMIT} per minute. Use an API key for a higher limit.` },
});

const createSseLimiter = () => rateLimit({
  ...common,
  limit: req => (req.apiClient ? Math.ceil(keyLimit() / 4) : ANONYMOUS_SSE_LIMIT),
  message: { error: `Too many stream connections. The limit is ${ANONYMOUS_SSE_LIMIT} per minute.` },
});

/** Turns TRUST_PROXY into an Express "trust proxy" value: a hop count, true/false, or addresses. */
function parseTrustProxy(raw) {
  if (raw === undefined || raw === '') return false;
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw === 'true' || raw === 'false') return raw === 'true';
  return raw;
}

module.exports = { createGlobalLimiter, createSseLimiter, parseTrustProxy };
