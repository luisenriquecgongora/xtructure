import { test } from "node:test";
import assert from "node:assert/strict";
import type { MemorySample } from "../src/memory.ts";
import { buildEngines, PISTONS_PER_ENGINE, pistonStroke, stepSteamPuffs, type SteamPuff } from "../src/engine.ts";

const G = 1024 ** 3;

function sample(ramUsed: number, vramUsed: number, temp: number | null = 50, load: number | null = 15): MemorySample {
  return {
    t: 1,
    ramUsed,
    ramTotal: 16 * G,
    commitUsed: ramUsed + 2 * G,
    commitLimit: 24 * G,
    gpus: [{ name: "NVIDIA GeForce GTX 1650", total: 4 * G, used: vramUsed, temp, load }],
    disks: [],
    programs: [{ pid: 1, name: "ollama", ram: 2 * G, vram: vramUsed }],
    models: [],
    ollama: true,
  };
}

test("each steam engine has 10 pistons with active count matching 10% steps", () => {
  assert.equal(PISTONS_PER_ENGINE, 10);
  const low = buildEngines(sample(3.2 * G, 0.8 * G, 45, 10)).engines;
  assert.equal(low[0].activePistons, 2, "20% RAM -> 2 of 10 pistons");
  assert.equal(low[1].activePistons, 2, "20% VRAM -> 2 of 10 pistons");

  const high = buildEngines(sample(12.8 * G, 3.6 * G, 82, 90)).engines;
  assert.equal(high[0].activePistons, 8, "80% RAM -> 8 of 10 pistons");
  assert.equal(high[1].activePistons, 9, "90% VRAM -> 9 of 10 pistons");
  assert.ok(high[1].rpmRadPerSec > low[1].rpmRadPerSec * 2, "higher usage/load drives pistons faster");
  assert.ok(high[1].steamRate > low[1].steamRate * 2, "higher usage/load emits more steam");
});

test("inactive pistons stay parked while active pistons oscillate between 0 and 1", () => {
  assert.equal(pistonStroke(8, 7, 1.23), 0.85, "piston 9 of 10 parked when 7 active");
  const s = pistonStroke(0, 7, 0);
  assert.ok(s >= 0 && s <= 1);
  assert.notEqual(pistonStroke(0, 7, 0), pistonStroke(0, 7, Math.PI));
});

test("stepSteamPuffs lifts, expands, and fades puffs until removed", () => {
  let puffs: SteamPuff[] = [{ x: 10, y: 50, vx: 5, vy: -40, r: 3, alpha: 0.5, maxAlpha: 0.5, color: "#E2E8F0" }];
  puffs = stepSteamPuffs(puffs, 0.05);
  assert.equal(puffs.length, 1);
  assert.ok(puffs[0].y < 50 && puffs[0].r > 3 && puffs[0].alpha < 0.5);
  for (let i = 0; i < 30; i++) puffs = stepSteamPuffs(puffs, 0.05);
  assert.equal(puffs.length, 0);
});
