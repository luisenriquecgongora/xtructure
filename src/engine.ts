// Pure physics and kinematics for the 10-Piston Steam Engine Memory & GPU visualizer.
// Each engine (RAM, GPU VRAM, Memory Limit) has 10 physical pistons (10% resolution each):
// - Active pistons = round(pct / 10) pumping in a staggered crankshaft firing wave
// - RPM (crankshaft angular speed) scales up with usage % and GPU compute load %
// - Steam emission rate and thermal glow intensify from cool steel -> amber -> red-hot
import type { MemorySample, MeterKind } from "./memory.ts";
import { levelOf, mainGpu, modelSplit, pctOf, topConsumers } from "./memory.ts";
import { computeHeat, thermalColor } from "./tanks.ts";

export const PISTONS_PER_ENGINE = 10;

export interface EngineSpec {
  key: MeterKind;
  label: string;
  subtitle: string;
  used: number;
  limit: number;
  pct: number;
  /** Number of pistons actively firing out of PISTONS_PER_ENGINE (0..10). */
  activePistons: number;
  /** Fractional fill (0..1) of the partial transition piston when between multiples of 10%. */
  partialLoad: number;
  /** Crankshaft speed in radians/second (higher usage/compute = faster pistons). */
  rpmRadPerSec: number;
  /** Thermal intensity (0..1): drives cylinder heat glow and steam tint. */
  heat: number;
  /** Steam puffs emitted per active piston per second. */
  steamRate: number;
  accentColor: string;
  level: "ok" | "warn" | "danger";
  temp: number | null;
  load: number | null;
  topSummary: string;
}

export interface SteamPuff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  alpha: number;
  maxAlpha: number;
  color: string;
}

/** Staggered firing-order phase offset (radians) for piston index 0..9 on the crankshaft. */
export function pistonPhase(index: number): number {
  const order = [0, 6, 2, 8, 4, 1, 7, 3, 9, 5];
  const slot = order[index % order.length];
  return (slot / PISTONS_PER_ENGINE) * Math.PI * 2;
}

/**
 * Normalized stroke position `0..1` (0 = top dead center, 1 = bottom dead center)
 * for piston `index` at crankshaft angle `theta`. Inactive pistons rest cleanly at 0.85.
 */
export function pistonStroke(index: number, activeCount: number, theta: number): number {
  if (index >= activeCount) return 0.85;
  const angle = theta + pistonPhase(index);
  return 0.5 - 0.5 * Math.cos(angle);
}

/** Builds the 2 or 3 10-piston steam engine specs from a live MemorySample. */
export function buildEngines(s: MemorySample): { engines: EngineSpec[]; spillingModels: string[] } {
  const gpu = mainGpu(s);
  const make = (
    key: MeterKind,
    label: string,
    subtitle: string,
    used: number,
    limit: number,
    temp: number | null,
    load: number | null
  ): EngineSpec => {
    const share = limit > 0 ? Math.max(0, Math.min(1, used / limit)) : 0;
    const pct = pctOf(used, limit);
    const exact = share * PISTONS_PER_ENGINE;
    const activePistons = share <= 0.005 ? 0 : Math.max(1, Math.min(PISTONS_PER_ENGINE, Math.round(exact)));
    const partialLoad = exact - Math.floor(exact);
    const heat = computeHeat(share, temp, load);
    const loadFactor = load != null ? load / 100 : share;
    // Smoothly accelerates from gentle 2.2 rad/s idle up to rapid 18 rad/s full throttle.
    const rpmRadPerSec = activePistons === 0 ? 0 : 2.2 + Math.max(share, loadFactor) * 15.8;
    const steamRate = activePistons === 0 ? 0 : 0.8 + heat * 4.5 + loadFactor * 2.5;
    const top = topConsumers(s, key, 2);
    const topSummary = top.length ? top.map(a => a.name).join(", ") : "";
    return {
      key,
      label,
      subtitle,
      used,
      limit,
      pct,
      activePistons,
      partialLoad,
      rpmRadPerSec,
      heat,
      steamRate,
      accentColor: thermalColor(heat),
      level: levelOf(used, limit),
      temp,
      load,
      topSummary,
    };
  };

  const engines: EngineSpec[] = [
    make("ram", "RAM ENGINE", "System memory", s.ramUsed, s.ramTotal, null, null),
    ...(gpu
      ? [make("gpu", "GPU VRAM ENGINE", gpu.name.replace(/^NVIDIA GeForce /, ""), gpu.used, gpu.total, gpu.temp, gpu.load)]
      : []),
    make("max", "COMMIT LIMIT ENGINE", "RAM + page file", s.commitUsed, s.commitLimit, null, null),
  ];

  const spillingModels = s.models.filter(m => modelSplit(m).spills).map(m => m.name);
  return { engines, spillingModels };
}

/** Advances rising steam exhaust puffs, expanding and fading them naturally. */
export function stepSteamPuffs(puffs: SteamPuff[], dt: number): SteamPuff[] {
  const safeDt = Math.min(0.05, Math.max(0.001, dt));
  const next: SteamPuff[] = [];
  for (const p of puffs) {
    p.x += p.vx * safeDt;
    p.y += p.vy * safeDt;
    p.vy *= 1 - safeDt * 0.7;
    p.r += (10 + p.r * 0.55) * safeDt;
    p.alpha -= safeDt * 0.72;
    if (p.alpha > 0.02) next.push(p);
  }
  return next;
}
