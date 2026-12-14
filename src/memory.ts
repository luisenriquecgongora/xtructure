// Pure helpers for the Memory view: types mirroring src-tauri/src/monitor.rs,
// warning levels, chart ranges and downsampling, and the VRAM / RAM split of
// a loaded model.
import { formatBytes } from "./format.ts";

export interface Gpu { name: string; total: number; used: number; temp: number | null; load: number | null }
export interface Program { pid: number; name: string; ram: number; vram: number }
export interface Model { name: string; size: number; vram: number; expires: string }
export interface DiskRead { mount: string; name: string; bytesPerSec: number }
export interface MemorySample {
  t: number; ramUsed: number; ramTotal: number; commitUsed: number; commitLimit: number;
  gpus: Gpu[]; disks: DiskRead[]; programs: Program[]; models: Model[]; ollama: boolean;
}
export interface MemoryPoint {
  t: number; ram: number; ramTotal: number; commit: number; commitLimit: number; vram: number; vramTotal: number;
  ramMax: number; commitMax: number; vramMax: number;
}
export interface MemoryAlert { t: number; kind: string; level: string; title: string; body: string }

/** Same marks as the alerts in monitor.rs. */
export const WARN_AT = 0.85;
export const DANGER_AT = 0.9;

export type Level = "ok" | "warn" | "danger";
export function levelOf(used: number, limit: number): Level {
  if (!limit) return "ok";
  const s = used / limit;
  return s >= DANGER_AT ? "danger" : s >= WARN_AT ? "warn" : "ok";
}
export const LEVEL_COLORS: Record<Level, string> = { ok: "#22C55E", warn: "#F59E0B", danger: "#EF4444" };

/** The dedicated GPU (most VRAM), the one local models use. */
export function mainGpu(s: MemorySample): Gpu | null {
  return s.gpus.reduce<Gpu | null>((best, g) => (!best || g.total > best.total ? g : best), null);
}

export const RANGES = [
  { key: "10m", label: "10 min", seconds: 600 },
  { key: "1h", label: "1 hour", seconds: 3600 },
  { key: "24h", label: "24 hours", seconds: 86400 },
  { key: "7d", label: "7 days", seconds: 7 * 86400 },
] as const;
export type RangeKey = (typeof RANGES)[number]["key"];

/** At most `max` points: each bucket keeps its last time, average and peak. */
export function downsample(points: MemoryPoint[], max: number): MemoryPoint[] {
  if (points.length <= max) return points;
  const size = Math.ceil(points.length / max);
  const out: MemoryPoint[] = [];
  for (let i = 0; i < points.length; i += size) {
    const b = points.slice(i, i + size);
    const avg = (f: (p: MemoryPoint) => number) => Math.round(b.reduce((s, p) => s + f(p), 0) / b.length);
    const peak = (f: (p: MemoryPoint) => number) => Math.max(...b.map(f));
    const last = b[b.length - 1];
    out.push({
      ...last,
      ram: avg(p => p.ram), commit: avg(p => p.commit), vram: avg(p => p.vram),
      ramMax: peak(p => Math.max(p.ramMax, p.ram)), commitMax: peak(p => Math.max(p.commitMax, p.commit)), vramMax: peak(p => Math.max(p.vramMax, p.vram)),
    });
  }
  return out;
}

/** Share of each series against its own limit, for one chart in percent. */
export function asShares(points: MemoryPoint[]): { t: number; ram: number; commit: number; vram: number }[] {
  const pct = (v: number, limit: number) => (limit ? Math.min(100, (v / limit) * 100) : 0);
  return points.map(p => ({ t: p.t, ram: pct(p.ram, p.ramTotal), commit: pct(p.commit, p.commitLimit), vram: pct(p.vram, p.vramTotal) }));
}

/** How much of a model is on the GPU, and whether it spills into RAM (slow). */
export function modelSplit(m: Model): { gpuShare: number; inRam: number; spills: boolean } {
  const gpuShare = m.size ? Math.min(1, m.vram / m.size) : 0;
  return { gpuShare, inRam: Math.max(0, m.size - m.vram), spills: m.size > 0 && m.vram < m.size };
}

/** Reading speed of a disk in MB/s, or null when idle (under 1 MB/s). */
export function readSpeed(d: DiskRead): string | null {
  const mb = d.bytesPerSec / (1024 * 1024);
  return mb < 1 ? null : `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB/s`;
}

export type MeterKind = "ram" | "gpu" | "max";

export function pctOf(used: number, limit: number): number {
  return limit ? Math.round((used / limit) * 100) : 0;
}

export function levelStatus(level: Level, kind: MeterKind): string {
  if (level === "ok") return "Healthy";
  if (level === "warn") return "High (above 85%)";
  return kind === "gpu"
    ? "Critical (above 90% — models spill into slow RAM)"
    : kind === "max"
      ? "Critical (above 90% — programs may crash when full)"
      : "Critical (above 90% — Windows is paging to disk)";
}

/** Top programs driving a given meter, biggest first (excluding zeroes). */
export function topConsumers(s: MemorySample, kind: MeterKind, limit = 3): { name: string; bytes: number }[] {
  const pick = (p: Program) => (kind === "gpu" ? p.vram : kind === "ram" ? p.ram : p.ram + p.vram);
  return [...s.programs]
    .map(p => ({ name: p.name, bytes: pick(p) }))
    .filter(x => x.bytes > 0)
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, limit);
}

/**
 * Multi-line tooltip explaining WHAT a meter measures, its current state,
 * and WHY it is at that percentage (loaded models + top apps).
 */
export function meterTooltip(kind: MeterKind, s: MemorySample): string {
  const lines: string[] = [];
  if (kind === "gpu") {
    const gpu = mainGpu(s);
    if (!gpu) return "GPU Memory (VRAM): no dedicated GPU detected.\nClick to open Memory & GPU view.";
    const pct = pctOf(gpu.used, gpu.total);
    const lvl = levelOf(gpu.used, gpu.total);
    lines.push(`GPU Memory (VRAM) · ${gpu.name.replace(/^NVIDIA GeForce /, "")}`);
    lines.push(`${formatBytes(gpu.used)} of ${formatBytes(gpu.total)} (${pct}%) — ${levelStatus(lvl, "gpu")}`);
    const extra = [
      gpu.load != null ? `GPU compute load: ${Math.round(gpu.load)}%` : null,
      gpu.temp != null ? `Temp: ${Math.round(gpu.temp)} °C` : null,
    ].filter(Boolean);
    if (extra.length) lines.push(extra.join(" · "));
    lines.push("Note: this % is video memory (VRAM), not GPU compute speed.");
    const gpuModels = s.models.filter(m => m.vram > 0);
    if (gpuModels.length) {
      lines.push(
        `Loaded models: ${gpuModels.map(m => {
          const sp = modelSplit(m);
          return sp.spills
            ? `${m.name} (${formatBytes(m.vram)} VRAM + ${formatBytes(sp.inRam)} RAM, slow)`
            : `${m.name} (${formatBytes(m.vram)})`;
        }).join(", ")}`
      );
    }
    const apps = topConsumers(s, "gpu", 3);
    if (apps.length) {
      lines.push(`Why (top VRAM apps): ${apps.map(a => `${a.name} (${formatBytes(a.bytes)})`).join(", ")}`);
    } else if (pct > 0 && gpuModels.length === 0) {
      lines.push("Why: used by Windows display compositor (DWM), GPU driver, or background GPU tasks.");
    }
    lines.push("Click to open the full Memory & GPU view.");
    return lines.join("\n");
  }

  if (kind === "ram") {
    const pct = pctOf(s.ramUsed, s.ramTotal);
    const lvl = levelOf(s.ramUsed, s.ramTotal);
    lines.push(`System RAM: ${formatBytes(s.ramUsed)} of ${formatBytes(s.ramTotal)} (${pct}%) — ${levelStatus(lvl, "ram")}`);
    const apps = topConsumers(s, "ram", 3);
    if (apps.length) {
      lines.push(`Why (top RAM apps): ${apps.map(a => `${a.name} (${formatBytes(a.bytes)})`).join(", ")}`);
    }
    const spilling = s.models.map(m => ({ m, sp: modelSplit(m) })).filter(x => x.sp.spills);
    if (spilling.length) {
      lines.push(`Models spilling into RAM: ${spilling.map(x => `${x.m.name} (+${formatBytes(x.sp.inRam)})`).join(", ")}`);
    }
    lines.push("Click to open the full Memory & GPU view.");
    return lines.join("\n");
  }

  const pct = pctOf(s.commitUsed, s.commitLimit);
  const lvl = levelOf(s.commitUsed, s.commitLimit);
  lines.push(`Memory limit (RAM + page file): ${formatBytes(s.commitUsed)} of ${formatBytes(s.commitLimit)} (${pct}%) — ${levelStatus(lvl, "max")}`);
  lines.push("Total memory promised to running apps. Programs crash if this reaches 100%.");
  const apps = topConsumers(s, "max", 3);
  if (apps.length) {
    lines.push(`Top apps: ${apps.map(a => `${a.name} (${formatBytes(a.bytes)})`).join(", ")}`);
  }
  lines.push("Click to open the full Memory & GPU view.");
  return lines.join("\n");
}

/** Concise status summary of XTRUCTURE and live machine state (for the bar header tooltip). */
export function appStateSummary(s: MemorySample | null, scanning: boolean, hasScan: boolean): string {
  const lines = ["XTRUCTURE — Live Disk, RAM & GPU Monitor"];
  lines.push(`Disk scan: ${scanning ? "Scanning in progress…" : hasScan ? "Ready (click ↻ to rescan)" : "No folder scanned yet"}`);
  if (s) {
    const gpu = mainGpu(s);
    const parts = [
      `RAM ${pctOf(s.ramUsed, s.ramTotal)}%`,
      gpu ? `GPU VRAM ${pctOf(gpu.used, gpu.total)}%` : null,
      `Limit ${pctOf(s.commitUsed, s.commitLimit)}%`,
    ].filter(Boolean);
    lines.push(`Memory: ${parts.join(" · ")}`);
    if (s.models.length) {
      const spills = s.models.filter(m => modelSplit(m).spills).length;
      lines.push(`Ollama: ${s.models.length} model${s.models.length === 1 ? "" : "s"} loaded${spills ? ` (${spills} spilling into RAM)` : ""}`);
    }
    const activeDisks = s.disks.map(d => ({ d, speed: readSpeed(d) })).filter(x => x.speed);
    if (activeDisks.length) {
      lines.push(`Disk reads: ${activeDisks.map(x => `${x.d.mount.replace(/\\$/, "")} ${x.speed}`).join(", ")}`);
    }
  } else {
    lines.push("Memory: Reading sensors…");
  }
  lines.push("Click a meter for Memory & GPU, or ⤢ for the full window.");
  return lines.join("\n");
}
