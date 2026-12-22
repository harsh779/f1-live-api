/**
 * Writes to the remote database, one at a time and in order, repeated until they
 * succeed. Without the order, a provisional result could arrive after the final
 * one and win. A newer value for the same key replaces one still waiting.
 */
function createWriteQueue({ firstRetryMs = 1000, maxRetryMs = 60000, log = console } = {}) {
  const waiting = new Map(); // key -> write()
  let working = null;
  let failures = 0;
  let wake = null;
  let flushing = 0;

  async function work() {
    while (waiting.size > 0) {
      const [key, write] = waiting.entries().next().value;
      try {
        await write();
        failures = 0;
        if (waiting.get(key) === write) waiting.delete(key);
      } catch (e) {
        failures += 1;
        const pause = Math.min(firstRetryMs * 2 ** (failures - 1), maxRetryMs);
        log.warn(`[TURSO] ${key} not stored yet (${e.message}); trying again in ${pause / 1000}s`);
        await new Promise(resolve => { const timer = setTimeout(resolve, pause); if (!flushing) timer.unref?.(); wake = () => { clearTimeout(timer); resolve(); }; });
        wake = null;
      }
    }
  }

  return {
    add(key, write) {
      waiting.delete(key);
      waiting.set(key, write);
      working ||= work().finally(() => { working = null; });
    },
    /** Resolves when everything is stored. A write waiting for its retry is tried at once. */
    async flush() {
      flushing += 1; // from here on a waiting retry keeps the process alive
      try {
        wake?.();
        while (working) await working;
      } finally { flushing -= 1; }
    },
    size: () => waiting.size,
  };
}

module.exports = { createWriteQueue };
