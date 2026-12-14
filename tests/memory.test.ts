import { test } from "node:test";
import assert from "node:assert/strict";
import { appStateSummary, asShares, downsample, levelOf, mainGpu, type MemoryPoint, type MemorySample, meterTooltip, modelSplit, readSpeed, topConsumers } from "../src/memory.ts";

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

test("topConsumers ranks apps by RAM, VRAM or combined usage", () => {
  const s: MemorySample = {
    t: 1,
    ramUsed: 12 * G, ramTotal: 16 * G,
    commitUsed: 16 * G, commitLimit: 24 * G,
    gpus: [{ name: "NVIDIA GeForce GTX 1650", total: 4 * G, used: 3 * G, temp: 71, load: 42 }],
    disks: [],
    programs: [
      { pid: 1, name: "chrome", ram: 4 * G, vram: 200 * 1024 * 1024 },
      { pid: 2, name: "ollama", ram: 1 * G, vram: 2.5 * G },
      { pid: 3, name: "notepad", ram: 20 * 1024 * 1024, vram: 0 },
    ],
    models: [{ name: "llama3:8b", size: 4 * G, vram: 2.5 * G, expires: "" }],
    ollama: true,
  };
  assert.deepEqual(topConsumers(s, "gpu", 3).map(x => x.name), ["ollama", "chrome"]);
  assert.deepEqual(topConsumers(s, "ram", 2).map(x => x.name), ["chrome", "ollama"]);
  assert.deepEqual(topConsumers(s, "max", 2).map(x => x.name), ["chrome", "ollama"]);
});

test("meterTooltip explains GPU VRAM percentage, compute load, models and top apps", () => {
  const s: MemorySample = {
    t: 1,
    ramUsed: 11 * G, ramTotal: 16 * G,
    commitUsed: 15 * G, commitLimit: 24 * G,
    gpus: [{ name: "NVIDIA GeForce GTX 1650", total: 4 * G, used: 2.8 * G, temp: 71, load: 35 }],
    disks: [{ mount: "F:\\", name: "SSD", bytesPerSec: 250 * 1024 * 1024 }],
    programs: [
      { pid: 1, name: "ollama", ram: 2 * G, vram: 2.2 * G },
      { pid: 2, name: "Code", ram: 3 * G, vram: 200 * 1024 * 1024 },
    ],
    models: [{ name: "llama3:8b", size: 4 * G, vram: 2.2 * G, expires: "" }],
    ollama: true,
  };
  const gpuTip = meterTooltip("gpu", s);
  assert.match(gpuTip, /GPU Memory \(VRAM\)/);
  assert.match(gpuTip, /70%/);
  assert.match(gpuTip, /GPU compute load: 35%/);
  assert.match(gpuTip, /llama3:8b/);
  assert.match(gpuTip, /Why \(top VRAM apps\): ollama/);

  const ramTip = meterTooltip("ram", s);
  assert.match(ramTip, /Why \(top RAM apps\): Code/);
  assert.match(ramTip, /Models spilling into RAM: llama3:8b/);

  const state = appStateSummary(s, false, true);
  assert.match(state, /RAM 69%/);
  assert.match(state, /GPU VRAM 70%/);
  assert.match(state, /1 model loaded \(1 spilling into RAM\)/);
  assert.match(state, /F: 250 MB\/s/);
});
