import { test } from "node:test";
import assert from "node:assert/strict";
import { type Candidate, grouped, pathsToMove, pickStale, selectionTotal, toggle } from "../src/cleanup.ts";

const c = (id: string, group: Candidate["group"], size: number, extra: Partial<Candidate> = {}): Candidate => ({
  id, group, label: id, paths: [id], size, why: "", comesBack: "", newest: 0, stale: false, warning: null, ...extra,
});
const items = [
  c("npm", "cache", 10),
  c("yarn", "cache", 30),
  c("temp", "temp", 5, { paths: ["t1", "t2"] }),
  c("old/node_modules", "project", 100, { stale: true }),
  c("app/target", "project", 200, { stale: true, warning: "Contains built programs" }),
];

test("groups come in a fixed order with the biggest first, empty ones dropped", () => {
  const g = grouped(items);
  assert.deepEqual(g.map(x => x.key), ["cache", "temp", "project"]);
  assert.deepEqual(g[0].items.map(x => x.id), ["yarn", "npm"]);
  assert.equal(g[2].size, 300);
  assert.deepEqual(grouped([c("a", "temp", 1)]).map(x => x.key), ["temp"]);
});

test("nothing is selected until the user ticks it", () => {
  assert.deepEqual(selectionTotal(items, new Set()), { count: 0, size: 0 });
  assert.deepEqual(pathsToMove(items, new Set()), []);
});

test("only ticked items are moved, with all their paths", () => {
  let picked = toggle(new Set(), "temp");
  picked = toggle(picked, "npm");
  assert.deepEqual(pathsToMove(items, picked), ["npm", "t1", "t2"]);
  assert.deepEqual(selectionTotal(items, picked), { count: 2, size: 15 });
  assert.deepEqual(pathsToMove(items, toggle(picked, "npm")), ["t1", "t2"], "unticking removes it");
});

test("ticking old ones skips anything with a warning", () => {
  assert.deepEqual([...pickStale(items, new Set())], ["old/node_modules"]);
});
