import { test } from "node:test";
import assert from "node:assert/strict";
import { capItems, squarify } from "../src/treemap.ts";

const area = (r: { w: number; h: number }) => r.w * r.h;

test("block areas are proportional to sizes and fill the rectangle", () => {
  const values = [6, 6, 4, 3, 2, 2, 1];
  const rects = squarify(values, { x: 0, y: 0, w: 600, h: 400 });
  const total = values.reduce((a, b) => a + b, 0);
  rects.forEach((r, i) => assert.ok(Math.abs(area(r) - (values[i] / total) * 240000) < 1e-6, `item ${i}`));
  assert.ok(Math.abs(rects.reduce((a, r) => a + area(r), 0) - 240000) < 1e-6);
});

test("blocks stay inside the rectangle and do not overlap", () => {
  const values = [50, 30, 10, 5, 3, 1, 1];
  const rects = squarify(values, { x: 10, y: 20, w: 300, h: 200 });
  for (const r of rects) {
    assert.ok(r.x >= 10 - 1e-9 && r.y >= 20 - 1e-9 && r.x + r.w <= 310 + 1e-9 && r.y + r.h <= 220 + 1e-9);
  }
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const a = rects[i], b = rects[j];
    const overlap = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    assert.ok(overlap < 1e-6, `${i} and ${j} overlap`);
  }
});

test("results keep the input order and zero sizes get empty blocks", () => {
  const rects = squarify([1, 0, 9], { x: 0, y: 0, w: 100, h: 100 });
  assert.equal(area(rects[1]), 0);
  assert.ok(area(rects[2]) > area(rects[0]));
  assert.deepEqual(squarify([], { x: 0, y: 0, w: 10, h: 10 }), []);
  assert.equal(area(squarify([5], { x: 0, y: 0, w: 0, h: 10 })[0]), 0);
});

test("blocks are reasonably square", () => {
  const rects = squarify([1, 1, 1, 1], { x: 0, y: 0, w: 100, h: 100 });
  for (const r of rects) assert.ok(Math.max(r.w / r.h, r.h / r.w) <= 1.01);
});

test("long lists fold into one others block", () => {
  const items = [5, 1, 9, 3, 7].map(size => ({ size, name: String(size) }));
  const capped = capItems(items, 3, (size, count) => ({ size, name: `others ${count}` }));
  assert.deepEqual(capped.map(c => c.name), ["9", "7", "others 3"]);
  assert.equal(capped[2].size, 9);
  assert.equal(capItems(items, 10, () => ({ size: 0, name: "" })).length, 5);
});
