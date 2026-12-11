// Pure helpers for the Memory view: types mirroring src-tauri/src/monitor.rs,
// warning levels, chart ranges and downsampling, and the VRAM / RAM split of
// a loaded model.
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
