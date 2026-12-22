/** Small cache with a time limit and a size limit. The least recently used entry is dropped first. */
class BoundedCache {
  constructor({ max, ttlMs }) {
    this.max = max;
    this.ttlMs = ttlMs;
    this.entries = new Map();
  }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    this.entries.delete(key);
    if (Date.now() > entry.expiry) return null;
    this.entries.set(key, entry);
    return entry.data;
  }

  set(key, data) {
    this.entries.delete(key);
    this.entries.set(key, { data, expiry: Date.now() + this.ttlMs });
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value);
  }

  get size() { return this.entries.size; }
}

module.exports = { BoundedCache };
