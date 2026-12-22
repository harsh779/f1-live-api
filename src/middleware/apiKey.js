/**
 * API keys, from the comma separated API_KEYS environment variable.
 * With none configured the API is open. Clients send a key in the x-api-key
 * header or the api_key query parameter.
 *
 * Identification and enforcement are separate steps so that the rate limiter
 * can sit between them: it needs to know who is calling, and it must also slow
 * down anyone guessing keys.
 */
const crypto = require('crypto');

const configuredKeys = () => (process.env.API_KEYS || '').split(',').map(k => k.trim()).filter(Boolean);
const digest = value => crypto.createHash('sha256').update(String(value)).digest();

function identifyApiKey(req, _res, next) {
  const presented = req.headers['x-api-key'] || req.query.api_key;
  req.apiKeyPresented = Boolean(presented);
  if (presented) {
    const candidate = digest(presented);
    const match = configuredKeys().find(key => crypto.timingSafeEqual(digest(key), candidate));
    if (match) req.apiClient = digest(match).toString('hex').slice(0, 16);
  }
  next();
}

function requireApiKey(req, res, next) {
  if (req.apiClient || configuredKeys().length === 0) return next();
  if (!req.apiKeyPresented) {
    return res.status(401).json({ error: 'API key required. Pass via x-api-key header or ?api_key= query param.' });
  }
  res.status(403).json({ error: 'Invalid API key.' });
}

module.exports = { identifyApiKey, requireApiKey };
