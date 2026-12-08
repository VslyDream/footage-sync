import { test } from "node:test";
import assert from "node:assert/strict";
import { validatePayload, parseSnapshot, readLimited, dayNumber, MAX_BODY_BYTES } from "../src/validate.js";
import { sample, NOW } from "./helpers.js";

const enc = (v) => new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v));

test("accepts the documented example", () => {
  const v = validatePayload(sample(), NOW);
  assert.ok(v);
  assert.deepEqual(v, sample());
});

test("accepts empty error/warning maps", () => {
  const p = sample();
  p.counters.errors = {}; p.counters.warnings = {};
  assert.ok(validatePayload(p, NOW));
});

test("rejects unknown or missing top-level fields", () => {
  assert.equal(validatePayload({ ...sample(), user: "x" }, NOW), null);
  const p = sample(); delete p.timing;
  assert.equal(validatePayload(p, NOW), null);
});

test("rejects unknown or missing nested fields", () => {
  const a = sample(); a.settings.path = "C:/x"; assert.equal(validatePayload(a, NOW), null);
  const b = sample(); delete b.counters.syncAuto; assert.equal(validatePayload(b, NOW), null);
  const c = sample(); c.timing.extra = 1; assert.equal(validatePayload(c, NOW), null);
});

test("rejects wrong schema, os and installId", () => {
  assert.equal(validatePayload(sample({ schema: 2 }), NOW), null);
  assert.equal(validatePayload(sample({ schema: "1" }), NOW), null);
  assert.equal(validatePayload(sample({ os: "linux" }), NOW), null);
  assert.equal(validatePayload(sample({ installId: "not-a-uuid" }), NOW), null);
  assert.equal(validatePayload(sample({ installId: "3f2b8c1e-5a6d-1e7f-9a0b-1c2d3e4f5a6b" }), NOW), null, "v1 uuid");
  assert.equal(validatePayload(sample({ installId: "3F2B8C1E-5A6D-4E7F-9A0B-1C2D3E4F5A6B" }), NOW), null, "upper case");
});

test("rejects bad numbers", () => {
  for (const bad of [-1, 1.5, "3", NaN, Infinity, 1e15, null, true]) {
    const p = sample(); p.counters.syncManual = bad;
    assert.equal(validatePayload(p, NOW), null, String(bad));
  }
  const t = sample(); t.timing.scanMsTotal = -5; assert.equal(validatePayload(t, NOW), null);
  const s = sample(); s.settings.links = 100000; assert.equal(validatePayload(s, NOW), null);
  const b = sample(); b.settings.timeline = 1; assert.equal(validatePayload(b, NOW), null);
});

test("kinds: regex and at most 32", () => {
  for (const bad of ["Media", "with space", "C:/path", "a".repeat(33), "", "__proto__", "файл"]) {
    const p = sample(); p.counters.errors = { [bad]: 1 };
    assert.equal(validatePayload(p, NOW), null, bad);
  }
  const many = sample();
  many.counters.warnings = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, 1]));
  assert.equal(validatePayload(many, NOW), null);
  many.counters.warnings = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`k${i}`, 1]));
  assert.ok(validatePayload(many, NOW));
  const neg = sample(); neg.counters.errors = { x: -1 }; assert.equal(validatePayload(neg, NOW), null);
});

test("__proto__ key from JSON text is rejected", () => {
  const text = JSON.stringify(sample()).replace('"media-error"', '"__proto__"');
  assert.equal(parseSnapshot(enc(text), NOW), null);
});

test("versions must look like versions, not free text", () => {
  assert.ok(validatePayload(sample({ plugin: "0.3.0-beta.1" }), NOW));
  assert.ok(validatePayload(sample({ premiere: "25.6.2.12" }), NOW));
  for (const bad of ["", "latest", "0.3.0 my mac", "1".repeat(40), "C:\\Users"]) {
    assert.equal(validatePayload(sample({ plugin: bad }), NOW), null, bad);
  }
});

test("day must be a real date within one day of server time", () => {
  assert.ok(validatePayload(sample({ day: "2026-12-08" }), NOW));
  assert.ok(validatePayload(sample({ day: "2026-12-10" }), NOW));
  assert.equal(validatePayload(sample({ day: "2026-12-07" }), NOW), null);
  assert.equal(validatePayload(sample({ day: "2026-02-30" }), Date.parse("2026-03-01T00:00:00Z")), null);
  assert.equal(validatePayload(sample({ day: "09.12.2026" }), NOW), null);
  assert.equal(dayNumber("2026-13-01"), null);
});

test("rejects arrays and non-objects", () => {
  for (const v of [null, [], "x", 1, [sample()]]) assert.equal(validatePayload(v, NOW), null);
  const p = sample(); p.counters.errors = []; assert.equal(validatePayload(p, NOW), null);
});

test("parseSnapshot: size, encoding and JSON", () => {
  assert.ok(parseSnapshot(enc(sample()), NOW));
  assert.equal(parseSnapshot(enc(""), NOW), null);
  assert.equal(parseSnapshot(enc("{"), NOW), null);
  assert.equal(parseSnapshot(new Uint8Array([0xff, 0xfe]), NOW), null);
  const big = JSON.stringify(sample()) + " ".repeat(MAX_BODY_BYTES);
  assert.equal(parseSnapshot(enc(big), NOW), null);
});

test("readLimited stops past the limit", async () => {
  const stream = (n, parts) => new ReadableStream({
    start(c) { for (let i = 0; i < parts; i++) c.enqueue(new Uint8Array(n)); c.close(); },
  });
  assert.equal((await readLimited(stream(1000, 4), 4096)).byteLength, 4000);
  assert.equal(await readLimited(stream(1000, 5), 4096), null);
  assert.equal((await readLimited(null)).byteLength, 0);
});
