import { test } from "node:test";
import assert from "node:assert/strict";
import type { MemorySample } from "../src/memory.ts";
import { buildTanks, computeHeat, stepVaporParticles, thermalColor, type VaporParticle } from "../src/tanks.ts";

const G = 1024 ** 3;

function sample(ramUsed: number, vramUsed: number, temp: number | null = 50, load: number | null = 10): MemorySample {
  return {
    t: 1,
    ramUsed,
    ramTotal: 16 * G,
    commitUsed: ramUsed + 2 * G,
    commitLimit: 24 * G,
    gpus: [{ name: "NVIDIA GeForce GTX 1650", total: 4 * G, used: vramUsed, temp, load }],
    disks: [],
    programs: [
      { pid: 1, name: "ollama", ram: 2 * G, vram: vramUsed },
      { pid: 2, name: "Code", ram: 3 * G, vram: 100 * 1024 * 1024 },
    ],
    models: [{ name: "llama3:8b", size: 6 * G, vram: 3 * G, expires: "" }],
    ollama: true,
  };
}

test("85% used RAM leaves 15% calm liquid and evaporates 85% into faster hot vapor", () => {
  const cool = buildTanks(sample(3.2 * G, 0.4 * G, 42, 5)).tanks[0];
  const hot = buildTanks(sample(13.6 * G, 3.6 * G, 84, 92)).tanks[0];
  assert.equal(hot.pct, 85);
  assert.ok(Math.abs(hot.liquidShare - 0.15) < 0.01);
  assert.ok(Math.abs(hot.usedShare - 0.85) < 0.01);
  assert.ok(hot.particleCount > cool.particleCount, "more evaporated vapor particles when fuller");
  assert.ok(hot.targetSpeed > cool.targetSpeed * 2, "vapor moves much faster when hot/full");
  assert.ok(hot.heat > cool.heat);
});

test("computeHeat and thermalColor shift from cool cyan to red-hot under load", () => {
  assert.equal(thermalColor(0), "#22d3ee");
  assert.equal(thermalColor(1), "#ef4444");
  assert.ok(computeHeat(0.9, 85, 90) > 0.9);
  assert.ok(computeHeat(0.15, 40, 0) < 0.1);
});

test("stepVaporParticles keeps particles bounded inside the evaporated chamber", () => {
  const pts: VaporParticle[] = [
    { x: 5, y: 5, vx: -100, vy: -100, r: 3, app: "Code", color: "#38BDF8" },
    { x: 95, y: 95, vx: 100, vy: 100, r: 3, app: "ollama", color: "#FACC15" },
  ];
  stepVaporParticles(pts, 0.04, 10, 90, 10, 80, 120);
  for (const p of pts) {
    assert.ok(p.x >= 10 + p.r && p.x <= 90 - p.r);
    assert.ok(p.y >= 10 + p.r && p.y <= 77 - p.r);
  }
});

test("buildTanks flags spilling Ollama models for the overflow pipe", () => {
  const { tanks, spillingModels } = buildTanks(sample(10 * G, 3 * G));
  assert.equal(tanks.length, 3);
  assert.deepEqual(spillingModels, ["llama3:8b"]);
});
