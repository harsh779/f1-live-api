/**
 * Where Formula 1's data comes from. The origins can be pointed at the weekend
 * simulator (tools/simulator), and only at this machine: production always
 * talks to Formula 1.
 */
const DEFAULTS = {
  F1_LIVE_ORIGIN: 'https://livetiming.formula1.com',
  F1_SITE_ORIGIN: 'https://www.formula1.com',
};

function originFor(name, env = process.env) {
  if (!env[name]) return DEFAULTS[name];
  const url = new URL(env[name]);
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw new Error(`${name} may only point at a simulator on this machine`);
  }
  return url.origin;
}

module.exports = {
  LIVE_ORIGIN: originFor('F1_LIVE_ORIGIN'),
  SITE_ORIGIN: originFor('F1_SITE_ORIGIN'),
  originFor,
};
