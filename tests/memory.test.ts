import { test } from "node:test";
import assert from "node:assert/strict";
import { asShares, downsample, levelOf, mainGpu, type MemoryPoint, type MemorySample, modelSplit, readSpeed } from "../src/memory.ts";

const G = 1024 ** 3;
const pt = (t: number, ram: number): MemoryPoint => ({ t, ram, ramTotal: 16 * G, commit: ram, commitLimit: 25 * G, vram: 0, vramTotal: 4 * G, ramMax: ram, commitMax: ram, vramMax: 0 });

test("levels follow the alert marks", () => {
  assert.equal(levelOf(8, 16), "ok");
  assert.equal(levelOf(14, 16), "warn");
  assert.equal(levelOf(15, 16), "danger");
  assert.equal(levelOf(5, 0), "ok", "no limit known");
});

test("the dedicated GPU is the one with the most VRAM", () => {
  const s = { gpus: [{ name: "iGPU", total: G, used: 0, temp: null, load: null }, { name: "GTX", total: 4 * G, used: 0, temp: 70, load: 5 }] } as unknown as MemorySample;
  assert.equal(mainGpu(s)?.name, "GTX");
  assert.equal(mainGpu({ gpus: [] } as unknown as MemorySample), null);
});

test("downsampling keeps the peaks and the last time of each bucket", () => {
  const pts = [pt(0, 2 * G), pt(2, 10 * G), pt(4, 3 * G), pt(6, 3 * G)];
  const d = downsample(pts, 2);
  assert.equal(d.length, 2);
  assert.deepEqual(d.map(p => p.t), [2, 6]);
  assert.equal(d[0].ram, 6 * G, "average");
  assert.equal(d[0].ramMax, 10 * G, "a short spike is not lost");
  assert.equal(downsample(pts, 10), pts, "short series untouched");
});

test("shares are percent of each series' own limit", () => {
  const [s] = asShares([{ ...pt(0, 8 * G), vram: 3 * G }]);
  assert.equal(s.ram, 50);
  assert.equal(s.vram, 75);
  assert.equal(asShares([{ ...pt(0, 0), vramTotal: 0 }])[0].vram, 0, "no GPU");
});

test("a model that does not fit in VRAM is flagged with what sits in RAM", () => {
  assert.deepEqual(modelSplit({ name: "a", size: 6 * G, vram: 3 * G, expires: "" }), { gpuShare: 0.5, inRam: 3 * G, spills: true });
  assert.equal(modelSplit({ name: "b", size: G, vram: G, expires: "" }).spills, false);
});

test("disk speed shows only while reading", () => {
  assert.equal(readSpeed({ mount: "F:\\", name: "SSD", bytesPerSec: 300 * 1024 * 1024 }), "300 MB/s");
  assert.equal(readSpeed({ mount: "F:\\", name: "SSD", bytesPerSec: 12_000 }), null);
});
