// End-to-end checks of the Worker handler with a node:sqlite stand-in for D1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handle, keyMatches, MAX_NEW_INSTALLS_PER_DAY } from "../src/handler.js";
import { fakeD1, sample, NOW, ID } from "./helpers.js";

const KEY = "test-key-0123456789abcdef";
const BASE = "https://stats.example";
const env = () => ({ DB: fakeD1(), SUMMARY_KEY: KEY });

function post(body, headers = { "Content-Type": "application/json" }) {
  return new Request(`${BASE}/v1/stats`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
}

function uuid(i) {
  return `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
}

test("accepts a valid snapshot with 204 and stores only the snapshot", async () => {
  const e = env();
  const res = await handle(post(sample()), e, NOW);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
  const rows = e.DB.raw.prepare("SELECT * FROM snapshots").all();
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0]), ["install_id", "day", "payload"]);
  assert.deepEqual(JSON.parse(rows[0].payload), sample());
  const inst = e.DB.raw.prepare("SELECT * FROM installs").all();
  assert.deepEqual({ ...inst[0] }, { install_id: ID, first_day: "2026-12-09", last_day: "2026-12-09", first_seen: "2026-12-09" });
});

test("same install and day keeps only the latest snapshot", async () => {
  const e = env();
  await handle(post(sample()), e, NOW);
  const later = sample(); later.counters.syncManual = 99;
  assert.equal((await handle(post(later), e, NOW)).status, 204);
  const rows = e.DB.raw.prepare("SELECT payload FROM snapshots").all();
  assert.equal(rows.length, 1);
  assert.equal(JSON.parse(rows[0].payload).counters.syncManual, 99);
});

test("a new day adds a row and moves last_day forward, an older day does not move it back", async () => {
  const e = env();
  await handle(post(sample()), e, NOW);
  await handle(post(sample({ day: "2026-12-10" })), e, NOW);
  await handle(post(sample({ day: "2026-12-08" })), e, NOW);
  assert.equal(e.DB.raw.prepare("SELECT COUNT(*) AS n FROM snapshots").get().n, 3);
  const i = e.DB.raw.prepare("SELECT first_day, last_day FROM installs").get();
  assert.deepEqual({ ...i }, { first_day: "2026-12-08", last_day: "2026-12-10" });
});

test("invalid input gets 400 with an empty body and nothing is stored", async () => {
  const e = env();
  const cases = [
    post({ ...sample(), extra: 1 }),
    post("not json"),
    post(sample(), { "Content-Type": "text/plain" }),
    post(JSON.stringify(sample()) + " ".repeat(5000)),
  ];
  for (const req of cases) {
    const res = await handle(req, e, NOW);
    assert.equal(res.status, 400);
    assert.equal(await res.text(), "");
  }
  assert.equal(e.DB.raw.prepare("SELECT COUNT(*) AS n FROM snapshots").get().n, 0);
});

test("CORS preflight and wrong methods", async () => {
  const res = await handle(new Request(`${BASE}/v1/stats`, { method: "OPTIONS" }), env(), NOW);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("Access-Control-Allow-Methods"), "POST, OPTIONS");
  assert.equal(res.headers.get("Access-Control-Allow-Credentials"), null);
  assert.equal((await handle(new Request(`${BASE}/v1/stats`), env(), NOW)).status, 405);
  assert.equal((await handle(new Request(`${BASE}/`), env(), NOW)).status, 404);
});

test("limits new installIds per day, known installs still pass", async () => {
  const e = env();
  e.DB.raw.exec("BEGIN");
  const ins = e.DB.raw.prepare("INSERT INTO installs VALUES (?, '2026-12-09', '2026-12-09', '2026-12-09')");
  for (let i = 0; i < MAX_NEW_INSTALLS_PER_DAY - 1; i++) ins.run(uuid(i));
  e.DB.raw.exec("COMMIT");
  assert.equal((await handle(post(sample()), e, NOW)).status, 204, "last free slot");
  assert.equal((await handle(post(sample({ installId: uuid(999999) })), e, NOW)).status, 429);
  assert.equal((await handle(post(sample()), e, NOW)).status, 204, "known install");
  const tomorrow = NOW + 86_400_000;
  assert.equal((await handle(post(sample({ installId: uuid(999999), day: "2026-12-10" })), e, tomorrow)).status, 204);
});

test("summary is hidden without the right key", async () => {
  const e = env();
  for (const q of ["", "?key=", "?key=wrong", `?key=${KEY}x`]) {
    assert.equal((await handle(new Request(`${BASE}/summary${q}`), e, NOW)).status, 404);
    assert.equal((await handle(new Request(`${BASE}/summary.json${q}`), e, NOW)).status, 404);
  }
  assert.equal((await handle(new Request(`${BASE}/summary?key=undefined`), { DB: e.DB }, NOW)).status, 404);
  assert.equal(keyMatches("short", "short"), false, "too short keys never match");
});

test("summary html and json with the right key", async () => {
  const e = env();
  await handle(post(sample()), e, NOW);
  await handle(post(sample({ installId: uuid(1), os: "mac", plugin: "0.2.0" })), e, NOW);
  const json = await handle(new Request(`${BASE}/summary.json?key=${KEY}`), e, NOW);
  assert.equal(json.status, 200);
  assert.equal(json.headers.get("Cache-Control"), "no-store");
  const s = await json.json();
  assert.equal(s.installs.total, 2);
  assert.equal(s.counters.syncManual, 8);
  assert.equal(s.daily[0].active, 2);
  assert.equal(s.daily[0].new, 2);
  const html = await handle(new Request(`${BASE}/summary?key=${KEY}`), e, NOW);
  assert.equal(html.status, 200);
  assert.match(html.headers.get("Content-Type"), /text\/html/);
  assert.equal(html.headers.get("Referrer-Policy"), "no-referrer");
  assert.match(await html.text(), /Установок всего/);
});

test("database failure gives 503 without details", async () => {
  const e = { DB: { prepare() { throw new Error("boom with secrets"); } }, SUMMARY_KEY: KEY };
  const res = await handle(post(sample()), e, NOW);
  assert.equal(res.status, 503);
  assert.equal(await res.text(), "");
});

test("entry module has only a default export", async () => {
  const mod = await import("../src/index.js");
  assert.deepEqual(Object.keys(mod), ["default"]);
  assert.equal(typeof mod.default.fetch, "function");
});
