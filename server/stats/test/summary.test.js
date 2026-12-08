import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSummary, renderSummaryHtml, escapeHtml } from "../src/summary.js";
import { sample } from "./helpers.js";

const inst = (id, lastDay, over = {}) => ({ installId: id, firstDay: lastDay, lastDay, payload: sample({ installId: id, day: lastDay, ...over }) });

test("counts installs and activity windows", () => {
  const s = buildSummary({
    today: "2026-12-09",
    installs: [inst("a", "2026-12-09"), inst("b", "2026-12-03"), inst("c", "2026-12-02"), inst("d", "2026-11-10"), inst("e", "2026-11-09")],
  });
  assert.deepEqual(s.installs, { total: 5, active7: 2, active30: 4 });
});

test("sums counters and averages timing over latest snapshots", () => {
  const b = sample(); b.timing = { scanCount: 5, scanMsTotal: 500, syncCount: 0, syncMsTotal: 0 };
  b.counters.errors = { "media-error": 1, conflict: 3 }; b.counters.warnings = {};
  const s = buildSummary({ today: "2026-12-09", installs: [inst("a", "2026-12-09"), { installId: "b", firstDay: "2026-12-09", lastDay: "2026-12-09", payload: b }] });
  assert.equal(s.counters.syncManual, 8);
  assert.equal(s.counters.filesVideo, 20);
  assert.equal(s.timing.scanMsAvg, 300); // (2500+500)/(5+5)
  assert.equal(s.timing.syncMsAvg, 2000); // 10000/5
  assert.deepEqual(s.errors, [{ key: "media-error", count: 3, installs: 2 }, { key: "conflict", count: 3, installs: 1 }]);
  assert.deepEqual(s.warnings, [{ key: "fragmented", count: 1, installs: 1 }]);
  assert.equal(s.settings.linksAvg, 3);
  assert.equal(s.settings.timelineOn, 2);
});

test("version breakdown with 30-day activity", () => {
  const s = buildSummary({
    today: "2026-12-09",
    installs: [inst("a", "2026-12-09"), inst("b", "2026-12-09", { plugin: "0.2.0", os: "mac" }), inst("c", "2026-10-01", { plugin: "0.2.0" })],
  });
  assert.deepEqual(s.versions.plugin, [{ key: "0.2.0", total: 2, active30: 1 }, { key: "0.3.0", total: 1, active30: 1 }]);
  assert.deepEqual(s.versions.os, [{ key: "win", total: 2, active30: 1 }, { key: "mac", total: 1, active30: 1 }]);
});

test("empty data gives zeros and null averages", () => {
  const s = buildSummary({ today: "2026-12-09", installs: [] });
  assert.equal(s.installs.total, 0);
  assert.equal(s.timing.scanMsAvg, null);
  assert.equal(s.daily.length, 30);
  assert.match(renderSummaryHtml(s), /нет данных/);
});

test("daily table fills missing days with zeros, newest first", () => {
  const s = buildSummary({ today: "2026-12-09", installs: [], daily: [{ day: "2026-12-08", active: 7 }], newByDay: [{ day: "2026-12-09", count: 2 }], days: 3 });
  assert.deepEqual(s.daily, [
    { day: "2026-12-09", active: 0, new: 2 },
    { day: "2026-12-08", active: 7, new: 0 },
    { day: "2026-12-07", active: 0, new: 0 },
  ]);
});

test("html page has no scripts or external resources and escapes text", () => {
  const html = renderSummaryHtml(buildSummary({ today: "2026-12-09", installs: [inst("a", "2026-12-09")] }));
  assert.doesNotMatch(html, /<script|src=|href=|@import|url\(/i);
  assert.match(html, /media-error/);
  assert.equal(escapeHtml(`<a href="x">'&`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;");
});
