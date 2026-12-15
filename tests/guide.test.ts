import test from "node:test";
import assert from "node:assert/strict";
import { filterGuideSections, GUIDE_SECTIONS, SHORTCUTS } from "../src/guide.ts";

test("guide covers all core XTRUCTURE subsystems with entries", () => {
  const ids = GUIDE_SECTIONS.map(s => s.id);
  assert.deepEqual(ids, ["engine", "storage", "minibar", "cleanup", "shortcuts"]);
  for (const sec of GUIDE_SECTIONS) {
    assert.ok(sec.entries.length > 0, `section ${sec.id} should have entries`);
  }
  assert.ok(SHORTCUTS.length >= 6);
});

test("filterGuideSections filters by topic and keyword query", () => {
  assert.equal(filterGuideSections("", "engine").length, 1);
  assert.equal(filterGuideSections("", "engine")[0].id, "engine");

  const pistonHits = filterGuideSections("piston");
  assert.ok(pistonHits.some(s => s.id === "engine"));

  const appbarHits = filterGuideSections("AppBar");
  assert.equal(appbarHits.length, 1);
  assert.equal(appbarHits[0].id, "minibar");

  assert.equal(filterGuideSections("zzznomatchzzz").length, 0);
});
