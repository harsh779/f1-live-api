/**
 * Merges F1's differential updates into existing state.
 *
 * F1 sends a full value once and then only what changed. A list arrives first
 * as a real array and is then patched with an object keyed by index:
 *   [a, b, c]  followed by  {"1": {"Value": "32.9"}}
 * The patch means "change element 1", never "the list is now this object".
 */
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isIndex  = k => /^\d+$/.test(k);

function deepMerge(target, patch) {
  if (patch === null || patch === undefined) return target;
  if (!isObject(patch)) return patch; // primitives and whole arrays replace

  const result = Array.isArray(target) ? target.slice() : { ...(isObject(target) ? target : {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (Array.isArray(result) && !isIndex(key)) continue; // markers such as _kf are not elements
    result[key] = isObject(value) ? deepMerge(result[key], value) : value;
  }
  return result;
}

/** Elements of an F1 list, whether it is an array, a sparse array or an index-keyed object. */
function toList(value) {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value)
    .filter(([key, item]) => isIndex(key) && item !== null && item !== undefined)
    .map(([, item]) => item);
}

module.exports = { deepMerge, toList };
