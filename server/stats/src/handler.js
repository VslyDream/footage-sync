// Request handler of the receiver for Footage Sync usage statistics (docs/STATS_PAYLOAD.md).
// Uses only the standard Request/Response API and the D1 binding `env.DB`, so the handler
// can also be exercised in Node with a stand-in database (see test/worker.test.js).
//
// Privacy: nothing about the request itself (address, User-Agent, headers, URL) is stored
// or logged. There are no console.* calls in this file on purpose.

import { MAX_BODY_BYTES, parseSnapshot, readLimited, utcDay, addDays } from "./validate.js";
import { buildSummary, renderSummaryHtml, DAILY_TABLE_DAYS } from "./summary.js";

/** At most this many never-seen installIds are accepted per UTC day; the rest get 429. */
export const MAX_NEW_INSTALLS_PER_DAY = 500;
/** The summary key must be at least this long, otherwise the summary stays closed. */
export const MIN_SUMMARY_KEY_LENGTH = 16;

const CORS = {
  // Anyone may already POST here without a browser; allowing any origin adds no power,
  // and no credentials are ever accepted, so `*` is safe.
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

const PAGE_HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function empty(status, headers = {}) {
  return new Response(null, { status, headers });
}

function notFound() {
  return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}

/** Constant-time string comparison (length is still revealed, which is fine for a random key). */
export function keyMatches(given, expected) {
  if (typeof expected !== "string" || expected.length < MIN_SUMMARY_KEY_LENGTH) return false;
  if (typeof given !== "string") return false;
  const a = new TextEncoder().encode(given), b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i];
  return diff === 0;
}

async function receive(request, env, now) {
  const type = (request.headers.get("Content-Type") || "").toLowerCase();
  if (!type.startsWith("application/json")) return empty(400, CORS);
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return empty(400, CORS);

  const bytes = await readLimited(request.body, MAX_BODY_BYTES);
  if (!bytes) return empty(400, CORS);
  const snap = parseSnapshot(bytes, now);
  if (!snap) return empty(400, CORS);

  const db = env.DB;
  const today = utcDay(now);
  const known = await db.prepare("SELECT 1 AS k FROM installs WHERE install_id = ?").bind(snap.installId).first();
  if (!known) {
    const row = await db.prepare("SELECT COUNT(*) AS n FROM installs WHERE first_seen = ?").bind(today).first();
    if (row && row.n >= MAX_NEW_INSTALLS_PER_DAY) return empty(429, CORS);
  }

  await db.batch([
    db.prepare(
      "INSERT INTO snapshots (install_id, day, payload) VALUES (?, ?, ?) " +
      "ON CONFLICT (install_id, day) DO UPDATE SET payload = excluded.payload",
    ).bind(snap.installId, snap.day, JSON.stringify(snap)),
    db.prepare(
      "INSERT INTO installs (install_id, first_day, last_day, first_seen) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT (install_id) DO UPDATE SET first_day = min(first_day, excluded.first_day), last_day = max(last_day, excluded.last_day)",
    ).bind(snap.installId, snap.day, snap.day, today),
  ]);
  return empty(204, CORS);
}

/** Reads what the summary needs from D1 and builds it. */
export async function loadSummary(db, now) {
  const today = utcDay(now);
  const since = addDays(today, -(DAILY_TABLE_DAYS - 1));
  const latest = await db.prepare(
    "SELECT i.install_id AS installId, i.first_day AS firstDay, i.last_day AS lastDay, s.payload AS payload " +
    "FROM installs i JOIN snapshots s ON s.install_id = i.install_id AND s.day = i.last_day",
  ).all();
  const daily = await db.prepare("SELECT day, COUNT(*) AS active FROM snapshots WHERE day >= ? GROUP BY day").bind(since).all();
  const fresh = await db.prepare("SELECT first_day AS day, COUNT(*) AS count FROM installs WHERE first_day >= ? GROUP BY first_day").bind(since).all();

  const installs = [];
  for (const r of latest.results || []) {
    let payload = null;
    try { payload = JSON.parse(r.payload); } catch { /* skip a damaged row */ }
    if (payload) installs.push({ installId: r.installId, firstDay: r.firstDay, lastDay: r.lastDay, payload });
  }
  return buildSummary({ today, installs, daily: daily.results || [], newByDay: fresh.results || [] });
}

async function summary(request, env, now, asJson) {
  const url = new URL(request.url);
  if (!keyMatches(url.searchParams.get("key"), env.SUMMARY_KEY)) return notFound();
  const s = await loadSummary(env.DB, now);
  if (asJson) {
    return new Response(JSON.stringify(s), { status: 200, headers: { ...PAGE_HEADERS, "Content-Type": "application/json; charset=utf-8" } });
  }
  return new Response(renderSummaryHtml(s), { status: 200, headers: { ...PAGE_HEADERS, "Content-Type": "text/html; charset=utf-8" } });
}

export async function handle(request, env, now = Date.now()) {
  try {
    const { pathname } = new URL(request.url);
    const method = request.method;
    if (pathname === "/v1/stats") {
      if (method === "OPTIONS") return empty(204, CORS);
      if (method === "POST") return await receive(request, env, now);
      return empty(405, { ...CORS, Allow: "POST, OPTIONS" });
    }
    if ((pathname === "/summary" || pathname === "/summary.json") && method === "GET") {
      return await summary(request, env, now, pathname === "/summary.json");
    }
    return notFound();
  } catch {
    // No details and no logging: the error could carry request data.
    return empty(503, CORS);
  }
}

