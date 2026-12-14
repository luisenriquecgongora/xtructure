import { test } from "node:test";
import assert from "node:assert/strict";
import type { Summary, Volume } from "../src/api.ts";
import type { MemorySample } from "../src/memory.ts";
import { memoryRecommendations, storageRecommendations } from "../src/recommendations.ts";

const G = 1024 ** 3;

function baseSample(overrides: Partial<MemorySample> = {}): MemorySample {
  return {
    t: 1,
    ramUsed: 8 * G,
    ramTotal: 16 * G,
    commitUsed: 10 * G,
    commitLimit: 24 * G,
    gpus: [{ name: "NVIDIA GeForce GTX 1650", total: 4 * G, used: 0.5 * G, temp: 55, load: 5 }],
    disks: [],
    programs: [{ pid: 1, name: "Code", ram: 2 * G, vram: 100 * 1024 * 1024 }],
    models: [],
    ollama: true,
    ...overrides,
  };
}

test("memoryRecommendations flags spilling Ollama models first with an unload action", () => {
  const s = baseSample({
    ramUsed: 14 * G,
    gpus: [{ name: "NVIDIA GeForce GTX 1650", total: 4 * G, used: 3.6 * G, temp: 82, load: 60 }],
    models: [{ name: "llama3:8b", size: 5.5 * G, vram: 3.3 * G, expires: "" }],
  });
  const recs = memoryRecommendations(s);
  assert.equal(recs[0].severity, "high");
  assert.match(recs[0].title, /spilling into CPU RAM/);
  assert.deepEqual(recs[0].action, { kind: "unload", model: "llama3:8b", label: "Unload llama3:8b" });
  assert.ok(recs.some(r => r.id === "vram-high"));
  assert.ok(recs.some(r => r.id === "gpu-hot"));
});

test("memoryRecommendations reports healthy state when headroom is good", () => {
  const recs = memoryRecommendations(baseSample());
  assert.equal(recs.length, 1);
  assert.equal(recs[0].id, "mem-healthy");
  assert.equal(recs[0].severity, "tip");
});

test("storageRecommendations flags tight drives, suggests offloading to bigger drive, and surfaces stale data", () => {
  const volumes: Volume[] = [
    { mount: "C:\\", name: "OS", total: 500 * G, free: 40 * G },
    { mount: "F:\\", name: "Data", total: 2000 * G, free: 1600 * G },
  ];
  const summary: Summary = {
    root: "C:\\",
    total: 400 * G,
    files: 1000,
    folders: 100,
    cloudBytes: 0,
    unreadable: 0,
    seconds: 2.0,
    cancelled: false,
    heavy: [{ id: 1, name: "Games", path: "C:\\Games", size: 80 * G, files: 200, cloudBytes: 0, newest: 0, hasChildren: true }],
    topFiles: [{ folderId: 1, path: "C:\\video.mov", name: "video.mov", size: 15 * G, modified: 0 }],
    byExt: [],
    byAge: { month: 50 * G, halfYear: 50 * G, year: 50 * G, older: 250 * G },
  };
  const recs = storageRecommendations(volumes, summary);
  assert.ok(recs.some(r => r.id === "drive-low-C:" && r.detail.includes("F:")));
  assert.ok(recs.some(r => r.id === "stale-data"));
  assert.ok(recs.some(r => r.action?.kind === "reveal" && r.action.path === "C:\\video.mov"));
});
