import { test } from "node:test";
import assert from "node:assert/strict";
import { CONSTRUCTION_DAYS, FLOOR, MAX_HEIGHT, MIN_HEIGHT, WORLD, buildSystemCity, depthSorted, heightFor, hitTest, iso, layoutCity, lotAt, shade, weather, type CityData } from "../src/city.ts";

const NOW = 2_000_000_000;
const day = 86400;
const folder = (id: number, name: string, size: number) => ({ id, name, path: `C:\\${name}`, size, newest: NOW });

function sample(): CityData {
  return {
    folder: folder(0, "root", 100),
    trail: [folder(9, "C:", 100)],
    districts: [
      { folder: folder(1, "music", 60), buildings: [
        { id: 11, name: "samples", size: 40, kind: "folder", newest: NOW - 2 * day },
        { id: null, name: "set.wav", size: 20, kind: "file", newest: NOW - 400 * day },
      ] },
      { folder: folder(2, "code", 30), buildings: [{ id: 21, name: "app", size: 30, kind: "folder", newest: NOW - 60 * day }] },
    ],
    loose: [{ id: null, name: "Everything else", size: 10, kind: "rest", newest: NOW }],
  };
}

test("each district gets a lot and every building sits inside its lot", () => {
  const c = layoutCity(sample(), NOW);
  assert.deepEqual(c.lots.map(l => l.name), ["music", "code", "Files here"]);
  for (const b of c.blocks) {
    const lot = c.lots.find(l => l.index === b.district)!;
    assert.ok(b.x >= lot.x - 1e-9 && b.y >= lot.y - 1e-9 && b.x + b.w <= lot.x + lot.w + 1e-9 && b.y + b.h <= lot.y + lot.h + 1e-9, b.name);
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= WORLD && b.y + b.h <= WORLD);
  }
  assert.equal(c.level, 2, "one folder above: level 2");
});

test("bigger means taller, with floors, within the limits", () => {
  assert.equal(heightFor(40, 40), MAX_HEIGHT);
  assert.ok(heightFor(10, 40) < heightFor(20, 40));
  assert.equal(heightFor(0, 40), MIN_HEIGHT);
  const c = layoutCity(sample(), NOW);
  const samples = c.blocks.find(b => b.name === "samples")!;
  assert.equal(samples.floors, Math.round(samples.height / FLOOR));
});

test("recent folders are under construction, year-old data is weathered", () => {
  const c = layoutCity(sample(), NOW);
  const by = (n: string) => c.blocks.find(b => b.name === n)!;
  assert.ok(by("samples").construction, `changed 2 days ago (< ${CONSTRUCTION_DAYS})`);
  assert.ok(!by("app").construction && !by("app").weathered);
  assert.ok(by("set.wav").weathered);
  assert.ok(!by("Everything else").construction, "the rest block is never a construction site");
});

test("clicks open the building's folder, else its district's", () => {
  const c = layoutCity(sample(), NOW);
  assert.equal(c.blocks.find(b => b.name === "samples")!.openId, 11);
  assert.equal(c.blocks.find(b => b.name === "set.wav")!.openId, 1);
  assert.equal(c.blocks.find(b => b.name === "Everything else")!.openId, null);
});

test("far blocks are drawn before near ones", () => {
  const sorted = depthSorted([{ x: 500, y: 500, w: 10, h: 10 }, { x: 0, y: 0, w: 10, h: 10 }]);
  assert.equal(sorted[0].x, 0);
});

test("hit testing finds the building under the pointer and the lot under a street", () => {
  const c = layoutCity(sample(), NOW);
  const b = c.blocks.find(x => x.name === "samples")!;
  const top = iso(b.x + b.w / 2, b.y + b.h / 2, b.height);
  assert.equal(hitTest(c.blocks, top)?.name, "samples");
  assert.equal(hitTest(c.blocks, iso(-400, -400)), null, "high above the city");
  const lot = c.lots[0];
  assert.equal(lotAt(c.lots, iso(lot.x + 1, lot.y + 1))?.name, lot.name);
});

test("colour helpers", () => {
  assert.equal(shade("#808080", 0.5), "#404040");
  assert.equal(shade("#ffffff", 2), "#ffffff");
  assert.equal(weather("#ff0000", 1), "#555555");
  assert.equal(weather("#123456", 0), "#123456");
});

test("buildSystemCity creates a whole-PC overview with one district per drive", () => {
  const G = 1024 ** 3;
  const { city, mountById } = buildSystemCity([
    { mount: "C:\\", name: "OS", total: 500 * G, free: 50 * G },
    { mount: "F:\\", name: "Data", total: 2000 * G, free: 1600 * G },
  ]);
  assert.equal(city.folder.size, 2500 * G);
  assert.equal(city.districts.length, 2);
  assert.equal(mountById[1], "C:\\");
  assert.equal(mountById[2], "F:\\");
  assert.equal(city.districts[0].buildings.length, 2);
  const layout = layoutCity(city, NOW);
  assert.equal(layout.lots.length, 2);
  assert.equal(layout.blocks.length, 4);
});
