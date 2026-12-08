// Strict validation of a usage-statistics snapshot (docs/STATS_PAYLOAD.md, schema 1).
// Pure functions only: no Cloudflare APIs, testable with `node --test`.

export const MAX_BODY_BYTES = 4096;
export const MAX_KINDS = 32;
export const KIND_RE = /^[a-z0-9-]{1,32}$/;
export const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
// Versions are short dotted numbers, optionally with a pre-release tag ("0.3.0", "25.6.2", "0.3.0-beta.1").
export const VERSION_RE = /^[0-9]{1,6}(\.[0-9]{1,6}){0,3}(-[0-9A-Za-z.]{1,16})?$/;

// Upper bounds keep obviously broken or hostile numbers out of the sums.
export const MAX_COUNT = 1_000_000_000; // any counter or *Count
export const MAX_MS_TOTAL = 10_000_000_000_000; // cumulative milliseconds
export const MAX_LINKS = 10_000;
// The plugin sends the UTC date of sending; allow one day of clock skew either way.
export const MAX_DAY_SKEW = 1;

const TOP_KEYS = ["schema", "installId", "day", "plugin", "premiere", "os", "settings", "counters", "timing"];
const SETTINGS_KEYS = ["links", "timeline", "auto"];
export const COUNTER_KEYS = [
  "syncManual", "syncAuto", "filesVideo", "filesAudio", "filesOther", "timelineClips",
  "markersAdded", "fragmentedSeen", "fragmentedImportOriginal", "fragmentedSkipped", "scanTimeouts",
];
const COUNTERS_KEYS = [...COUNTER_KEYS, "errors", "warnings"];
const TIMING_KEYS = ["scanCount", "scanMsTotal", "syncCount", "syncMsTotal"];

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function hasExactKeys(obj, keys) {
  const own = Object.keys(obj);
  return own.length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(obj, k));
}

function isInt(v, max) {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= max;
}

/** "YYYY-MM-DD" -> days since epoch, or null if the date does not exist. */
export function dayNumber(day) {
  if (typeof day !== "string" || !DAY_RE.test(day)) return null;
  const ms = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(ms)) return null;
  if (new Date(ms).toISOString().slice(0, 10) !== day) return null; // rejects 2026-02-30
  return Math.round(ms / 86_400_000);
}

export function utcDay(now) {
  return new Date(now).toISOString().slice(0, 10);
}

export function addDays(day, n) {
  return new Date(Date.parse(day + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
}

function validKindMap(map) {
  if (!isPlainObject(map)) return false;
  const keys = Object.keys(map);
  if (keys.length > MAX_KINDS) return false;
  return keys.every((k) => KIND_RE.test(k) && isInt(map[k], MAX_COUNT));
}

/**
 * Validates a parsed JSON value. Returns a normalised copy (fixed key order) or null.
 * @param {unknown} p parsed body
 * @param {number} now current time in ms (for the day window)
 */
export function validatePayload(p, now = Date.now()) {
  if (!isPlainObject(p) || !hasExactKeys(p, TOP_KEYS)) return null;
  if (p.schema !== 1) return null;
  if (typeof p.installId !== "string" || !UUID_V4_RE.test(p.installId)) return null;

  const d = dayNumber(p.day);
  const today = dayNumber(utcDay(now));
  if (d === null || Math.abs(d - today) > MAX_DAY_SKEW) return null;

  if (typeof p.plugin !== "string" || !VERSION_RE.test(p.plugin)) return null;
  if (typeof p.premiere !== "string" || !VERSION_RE.test(p.premiere)) return null;
  if (p.os !== "win" && p.os !== "mac") return null;

  const s = p.settings;
  if (!isPlainObject(s) || !hasExactKeys(s, SETTINGS_KEYS)) return null;
  if (!isInt(s.links, MAX_LINKS) || typeof s.timeline !== "boolean" || typeof s.auto !== "boolean") return null;

  const c = p.counters;
  if (!isPlainObject(c) || !hasExactKeys(c, COUNTERS_KEYS)) return null;
  if (!COUNTER_KEYS.every((k) => isInt(c[k], MAX_COUNT))) return null;
  if (!validKindMap(c.errors) || !validKindMap(c.warnings)) return null;

  const t = p.timing;
  if (!isPlainObject(t) || !hasExactKeys(t, TIMING_KEYS)) return null;
  if (!isInt(t.scanCount, MAX_COUNT) || !isInt(t.syncCount, MAX_COUNT)) return null;
  if (!isInt(t.scanMsTotal, MAX_MS_TOTAL) || !isInt(t.syncMsTotal, MAX_MS_TOTAL)) return null;

  const counters = {};
  for (const k of COUNTER_KEYS) counters[k] = c[k];
  counters.errors = sortedMap(c.errors);
  counters.warnings = sortedMap(c.warnings);
  return {
    schema: 1,
    installId: p.installId,
    day: p.day,
    plugin: p.plugin,
    premiere: p.premiere,
    os: p.os,
    settings: { links: s.links, timeline: s.timeline, auto: s.auto },
    counters,
    timing: { scanCount: t.scanCount, scanMsTotal: t.scanMsTotal, syncCount: t.syncCount, syncMsTotal: t.syncMsTotal },
  };
}

function sortedMap(m) {
  const out = {};
  for (const k of Object.keys(m).sort()) out[k] = m[k];
  return out;
}

/**
 * Parses raw body bytes. Returns the normalised snapshot or null.
 * @param {Uint8Array} bytes
 */
export function parseSnapshot(bytes, now = Date.now()) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_BODY_BYTES) return null;
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return validatePayload(parsed, now);
}

/**
 * Reads a body stream, giving up as soon as it exceeds `max` bytes.
 * Returns the bytes or null when too large. Works with any WHATWG ReadableStream.
 */
export async function readLimited(stream, max = MAX_BODY_BYTES) {
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      try { await reader.cancel(); } catch { /* ignore */ }
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}
