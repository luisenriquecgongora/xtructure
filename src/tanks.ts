// Pure physics and thermal-state math for the Memory & GPU Phase-Transition Tanks.
// Metaphor: each tank (RAM, GPU VRAM, Memory Limit) holds cool liquid water for FREE
// headroom; as memory is used, that share of the water boils/evaporates into fast-moving
// vapor particles above the surface. Higher usage or GPU temperature raises kinetic speed
// and shifts both the heating coils and vapor from cool cyan -> amber -> red-hot.
import type { MemorySample, MeterKind } from "./memory.ts";
import { levelOf, mainGpu, modelSplit, pctOf, topConsumers } from "./memory.ts";

export interface TankApp {
  name: string;
  bytes: number;
  color: string;
}

export interface TankSpec {
  key: MeterKind;
  label: string;
  subtitle: string;
  used: number;
  limit: number;
  pct: number;
  /** 0..1 fraction of the tank evaporated into vapor (= usage share). */
  usedShare: number;
  /** 0..1 fraction remaining as calm liquid water at the bottom (= free share). */
  liquidShare: number;
  /** 0..1 thermal intensity combining usage pressure, GPU compute load, and temp. */
  heat: number;
  /** Number of active vapor particles representing used memory. */
  particleCount: number;
  /** Target kinetic speed of vapor particles in logical px/sec. */
  targetSpeed: number;
  /** Rate of rising bubbles in the liquid pool (0..1). */
  boilRate: number;
  liquidColor: string;
  vaporColor: string;
  coilColor: string;
  level: "ok" | "warn" | "danger";
  temp: number | null;
  load: number | null;
  apps: TankApp[];
}

export interface VaporParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  app: string;
  color: string;
}

export interface Bubble {
  x: number;
  y: number;
  r: number;
  vy: number;
}

const APP_PALETTE = ["#38BDF8", "#FACC15", "#F97316", "#A78BFA", "#34D399"];

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

function mixHex(c1: string, c2: string, t: number): string {
  const k = Math.max(0, Math.min(1, t));
  const a = parseInt(c1.slice(1), 16);
  const b = parseInt(c2.slice(1), 16);
  const r = Math.round(lerp((a >> 16) & 255, (b >> 16) & 255, k));
  const g = Math.round(lerp((a >> 8) & 255, (b >> 8) & 255, k));
  const bl = Math.round(lerp(a & 255, b & 255, k));
  return `#${[r, g, bl].map(v => v.toString(16).padStart(2, "0")).join("")}`;
}

/** Maps thermal intensity (0 = cool, 0.55 = warm amber, 1 = red-hot) to a hex color. */
export function thermalColor(heat: number): string {
  const h = Math.max(0, Math.min(1, heat));
  if (h < 0.55) return mixHex("#22D3EE", "#F59E0B", h / 0.55);
  return mixHex("#F59E0B", "#EF4444", (h - 0.55) / 0.45);
}

/** Computes thermal intensity (0..1) from usage fraction plus optional GPU temp (°C) and compute load (%). */
export function computeHeat(usedShare: number, temp: number | null, load: number | null): number {
  const usageHeat = Math.max(0, Math.min(1, (usedShare - 0.15) / 0.8));
  const tempHeat = temp != null ? Math.max(0, Math.min(1, (temp - 40) / 48)) : 0;
  const loadHeat = load != null ? Math.max(0, Math.min(1, load / 100)) : 0;
  const base = Math.max(usageHeat, tempHeat * 0.9, usageHeat * 0.7 + loadHeat * 0.35);
  return Math.max(0, Math.min(1, base));
}

/** Builds the 2 or 3 tank physics specifications from a live MemorySample. */
export function buildTanks(s: MemorySample): { tanks: TankSpec[]; spillingModels: string[] } {
  const gpu = mainGpu(s);
  const make = (
    key: MeterKind,
    label: string,
    subtitle: string,
    used: number,
    limit: number,
    temp: number | null,
    load: number | null
  ): TankSpec => {
    const usedShare = limit > 0 ? Math.max(0, Math.min(1, used / limit)) : 0;
    const liquidShare = Math.max(0, 1 - usedShare);
    const heat = computeHeat(usedShare, temp, load);
    const apps = topConsumers(s, key, 4).map((a, i) => ({
      name: a.name,
      bytes: a.bytes,
      color: APP_PALETTE[i % APP_PALETTE.length],
    }));
    const particleCount = usedShare <= 0.01 ? 0 : Math.max(4, Math.round(usedShare * 48));
    const targetSpeed = lerp(24, 210, heat);
    const boilRate = Math.max(0, Math.min(1, (heat - 0.15) / 0.85));
    return {
      key,
      label,
      subtitle,
      used,
      limit,
      pct: pctOf(used, limit),
      usedShare,
      liquidShare,
      heat,
      particleCount,
      targetSpeed,
      boilRate,
      liquidColor: mixHex("#0EA5E9", "#EF4444", Math.max(0, (heat - 0.5) * 1.4)),
      vaporColor: thermalColor(heat),
      coilColor: mixHex("#334155", "#EF4444", heat),
      level: levelOf(used, limit),
      temp,
      load,
      apps,
    };
  };

  const tanks: TankSpec[] = [
    make("ram", "RAM", "System memory", s.ramUsed, s.ramTotal, null, null),
    ...(gpu
      ? [make("gpu", "GPU VRAM", gpu.name.replace(/^NVIDIA GeForce /, ""), gpu.used, gpu.total, gpu.temp, gpu.load)]
      : []),
    make("max", "MEMORY LIMIT", "RAM + page file", s.commitUsed, s.commitLimit, null, null),
  ];

  const spillingModels = s.models.filter(m => modelSplit(m).spills).map(m => m.name);
  return { tanks, spillingModels };
}

/**
 * Steps 2D vapor particles inside the evaporated region `[topY, liquidY]` of a tank,
 * relaxing speeds toward `targetSpeed` and applying elastic wall + surface bounces.
 */
export function stepVaporParticles(
  particles: VaporParticle[],
  dt: number,
  left: number,
  right: number,
  topY: number,
  liquidY: number,
  targetSpeed: number
): void {
  const safeDt = Math.min(0.05, Math.max(0.001, dt));
  const floorY = Math.max(topY + 8, liquidY - 3);
  for (const p of particles) {
    // Relax kinetic speed smoothly toward target thermal speed.
    const speed = Math.hypot(p.vx, p.vy) || 1;
    const desired = lerp(speed, targetSpeed, Math.min(1, safeDt * 4));
    const scale = desired / speed;
    p.vx *= scale;
    p.vy *= scale;

    p.x += p.vx * safeDt;
    p.y += p.vy * safeDt;

    if (p.x - p.r < left) {
      p.x = left + p.r;
      p.vx = Math.abs(p.vx);
    } else if (p.x + p.r > right) {
      p.x = right - p.r;
      p.vx = -Math.abs(p.vx);
    }

    if (p.y - p.r < topY) {
      p.y = topY + p.r;
      p.vy = Math.abs(p.vy);
    } else if (p.y + p.r > floorY) {
      p.y = floorY - p.r;
      p.vy = -Math.abs(p.vy);
    }
  }
}
