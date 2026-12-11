import { test } from "node:test";
import assert from "node:assert/strict";
import { ago, compactBytes, familyOf, formatBytes, percent } from "../src/format.ts";

test("sizes", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(77.7 * 1024 ** 3), "77.7 GB");
  assert.equal(formatBytes(150 * 1024 ** 3), "150 GB");
});

test("shares", () => {
  assert.equal(percent(1, 4), "25%");
  assert.equal(percent(1, 300), "0.3%");
  assert.equal(percent(1, 1e6), "<0.1%");
  assert.equal(percent(1, 0), "0%");
});

test("ages", () => {
  const now = 1000 * 86400;
  assert.equal(ago(0, now), "");
  assert.equal(ago(now, now), "today");
  assert.equal(ago(now - 3 * 86400, now), "3 days ago");
  assert.equal(ago(now - 70 * 86400, now), "2 months ago");
  assert.equal(ago(now - 30 * 86400, now), "1 month ago", "never 0 months");
  assert.equal(ago(now - 800 * 86400, now), "2 years ago");
});

test("file families", () => {
  assert.equal(familyOf("DJI_0046.MP4"), "video");
  assert.equal(familyOf("set.wav"), "audio");
  assert.equal(familyOf("rootfs.vhdx"), "disk");
  assert.equal(familyOf("libfoo.rlib"), "code");
  assert.equal(familyOf("README"), "other");
  assert.equal(familyOf(".gitignore"), "other");
});

test("compact sizes fit a 42 px column: whole numbers from 10 up, unit apart", () => {
  assert.deepEqual(compactBytes(63.2 * 1024 ** 3), ["63", "GB"]);
  assert.deepEqual(compactBytes(8.4 * 1024 ** 3), ["8.4", "GB"]);
  assert.deepEqual(compactBytes(512 * 1024 ** 2), ["512", "MB"]);
});
