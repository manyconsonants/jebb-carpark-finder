import { test } from "node:test";
import assert from "node:assert/strict";
import { esc, fmtDist, spokenDist, fmtAge, shortType } from "../public/js/lib/format.js";

test("esc escapes HTML special characters", () => {
  assert.equal(esc(`<a href="x">Tom & Jerry's</a>`), "&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;");
  assert.equal(esc(null), "");
});

test("fmtDist / spokenDist round to 10 m, then 0.1 km", () => {
  assert.equal(fmtDist(234), "~230 m");
  assert.equal(fmtDist(1260), "~1.3 km");
  assert.equal(spokenDist(995), "about 1000 metres");
  assert.equal(spokenDist(2040), "about 2.0 kilometres");
});

test("fmtAge", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");
  const ago = (ms) => fmtAge(new Date(now - ms), now);
  assert.equal(ago(20_000), "just now");
  assert.equal(ago(5 * 60_000), "5 min ago");
  assert.equal(ago(3 * 3600_000), "3 h ago");
  assert.equal(ago(72 * 3600_000), "3 days ago");
});

test("shortType uses everyday words", () => {
  assert.equal(shortType("Multi-Storey Car Park"), "Multi-storey");
  assert.equal(shortType("Basement Car Park"), "Basement");
  assert.equal(shortType("Surface Car Park"), "Open-air");
  assert.equal(shortType("Covered Car Park"), "Covered");
});
