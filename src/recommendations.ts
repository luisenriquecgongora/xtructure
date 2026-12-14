// Pure optimization recommendation engine for both Memory & GPU and Storage views.
// Read-only: produces prioritized, plain-English recommendations with concrete
// next actions based on live telemetry (never deletes or kills anything automatically).
import type { Summary, Volume } from "./api.ts";
import { formatBytes } from "./format.ts";
import { mainGpu, type MemorySample, modelSplit, pctOf, topConsumers } from "./memory.ts";

export type Severity = "high" | "medium" | "tip";

export type RecAction =
  | { kind: "unload"; model: string; label: string }
  | { kind: "cleanup"; label: string }
  | { kind: "scan"; path: string; label: string }
  | { kind: "openFolder"; id: number; label: string }
  | { kind: "reveal"; path: string; label: string };

export interface Recommendation {
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  action?: RecAction;
}

const GB = 1024 ** 3;
const SEVERITY_ORDER: Record<Severity, number> = { high: 0, medium: 1, tip: 2 };

function sortRecs(items: Recommendation[]): Recommendation[] {
  return items.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

/** Optimization recommendations for live RAM, GPU VRAM, commit limit and Ollama models. */
export function memoryRecommendations(s: MemorySample): Recommendation[] {
  const out: Recommendation[] = [];
  const gpu = mainGpu(s);
  const ramPct = pctOf(s.ramUsed, s.ramTotal);
  const commitPct = pctOf(s.commitUsed, s.commitLimit);
  const vramPct = gpu ? pctOf(gpu.used, gpu.total) : 0;

  // 1. Ollama models spilling out of VRAM into slow system RAM.
  for (const m of s.models) {
    const sp = modelSplit(m);
    if (sp.spills) {
      out.push({
        id: `spill-${m.name}`,
        severity: "high",
        title: `${m.name} is spilling into CPU RAM`,
        detail: `${formatBytes(sp.inRam)} of ${formatBytes(m.size)} sits in RAM (${Math.round(sp.gpuShare * 100)}% on GPU), which slows generation drastically. Unload it or use a smaller / more quantized model.`,
        action: { kind: "unload", model: m.name, label: `Unload ${m.name}` },
      });
    }
  }

  // 2. Windows commit limit (RAM + page file) nearing crash threshold.
  if (commitPct >= 85) {
    const top = topConsumers(s, "max", 2).map(a => `${a.name} (${formatBytes(a.bytes)})`).join(", ");
    out.push({
      id: "commit-high",
      severity: "high",
      title: `Memory limit at ${commitPct}% — crash risk`,
      detail: `${formatBytes(s.commitUsed)} of ${formatBytes(s.commitLimit)} committed. Apps crash or fail to start at 100%. Close heavy apps${top ? ` (${top})` : ""} or unload a local model.`,
    });
  }

  // 3. Dedicated GPU VRAM high or critical.
  if (gpu && vramPct >= 70) {
    const apps = topConsumers(s, "gpu", 2).map(a => `${a.name} (${formatBytes(a.bytes)})`).join(", ");
    const firstModel = s.models.find(m => m.vram > 0);
    out.push({
      id: "vram-high",
      severity: vramPct >= 85 ? "high" : "medium",
      title: `GPU VRAM is ${vramPct}% full (${formatBytes(gpu.used)})`,
      detail: `${apps ? `Main VRAM users: ${apps}. ` : ""}Freeing VRAM prevents 3D stutter and stops AI models from spilling into slower system RAM.`,
      action: firstModel ? { kind: "unload", model: firstModel.name, label: `Unload ${firstModel.name}` } : undefined,
    });
  }

  // 4. Physical RAM pressure.
  if (ramPct >= 75) {
    const apps = topConsumers(s, "ram", 3).map(a => `${a.name} (${formatBytes(a.bytes)})`).join(", ");
    out.push({
      id: "ram-high",
      severity: ramPct >= 88 ? "high" : "medium",
      title: `RAM usage is ${ramPct >= 88 ? "critical" : "high"} (${ramPct}%)`,
      detail: `${formatBytes(s.ramUsed)} of ${formatBytes(s.ramTotal)} in use.${apps ? ` Biggest: ${apps}.` : ""} Closing unused browser tabs or editors keeps Windows from paging to disk.`,
    });
  }

  // 5. GPU thermal warning.
  if (gpu && gpu.temp != null && gpu.temp >= 80) {
    out.push({
      id: "gpu-hot",
      severity: gpu.temp >= 88 ? "high" : "medium",
      title: `GPU running warm (${Math.round(gpu.temp)} °C)`,
      detail: "Sustained temperatures above 80 °C can trigger thermal throttling. Check vents/cooling profile or pause heavy GPU workloads.",
    });
  }

  // 6. Idle Ollama model holding VRAM when GPU compute is idle.
  if (gpu && (gpu.load == null || gpu.load < 5)) {
    const idleFit = s.models.find(m => m.vram >= 512 * 1024 * 1024 && !modelSplit(m).spills);
    if (idleFit && !out.some(r => r.action?.kind === "unload" && r.action.model === idleFit.name)) {
      out.push({
        id: `idle-model-${idleFit.name}`,
        severity: "tip",
        title: `Idle model holding ${formatBytes(idleFit.vram)} VRAM`,
        detail: `${idleFit.name} is still loaded while the GPU is idle. Unloading frees VRAM immediately (it reloads automatically next time you use it).`,
        action: { kind: "unload", model: idleFit.name, label: `Unload ${idleFit.name}` },
      });
    }
  }

  if (out.length === 0) {
    out.push({
      id: "mem-healthy",
      severity: "tip",
      title: "Memory & GPU look healthy",
      detail: `RAM at ${ramPct}%${gpu ? ` and GPU VRAM at ${vramPct}%` : ""}. Plenty of headroom for apps and local models right now.`,
    });
  }

  return sortRecs(out).slice(0, 5);
}

/** Optimization recommendations for drives (whole PC) and the active folder scan. */
export function storageRecommendations(volumes: Volume[], summary: Summary | null): Recommendation[] {
  const out: Recommendation[] = [];
  const biggestFreeDrive = [...volumes].sort((a, b) => b.free - a.free)[0] ?? null;

  // 1. Drives running low on free space.
  for (const v of volumes) {
    if (!v.total) continue;
    const freeShare = v.free / v.total;
    const label = v.mount.replace(/\\$/, "");
    const critical = freeShare < 0.08 || v.free < 20 * GB;
    const tight = freeShare < 0.15 || v.free < 60 * GB;
    if (critical || tight) {
      const offload = biggestFreeDrive && biggestFreeDrive.mount !== v.mount && biggestFreeDrive.free > v.free * 3
        ? ` You have ${formatBytes(biggestFreeDrive.free)} free on ${biggestFreeDrive.mount.replace(/\\$/, "")} for moving large archives or videos.`
        : "";
      out.push({
        id: `drive-low-${label}`,
        severity: critical ? "high" : "medium",
        title: `${label} is ${critical ? "running very low" : "getting tight"} (${formatBytes(v.free)} free)`,
        detail: `${Math.round((1 - freeShare) * 100)}% used of ${formatBytes(v.total)}. Keep at least 15–20 GB free for Windows updates and the page file.${offload}`,
        action: summary?.root.toUpperCase().startsWith(label.toUpperCase())
          ? { kind: "cleanup", label: "🧹 Find safe cleanups" }
          : { kind: "scan", path: v.mount, label: `Scan ${label}` },
      });
    }
  }

  if (summary) {
    // 2. Old untouched data (> 1 year).
    const oldBytes = summary.byAge.older;
    const oldShare = summary.total ? oldBytes / summary.total : 0;
    if (oldBytes >= 5 * GB || oldShare >= 0.25) {
      const target = biggestFreeDrive && !summary.root.toUpperCase().startsWith(biggestFreeDrive.mount.replace(/\\$/, "").toUpperCase())
        ? ` Consider archiving old folders to ${biggestFreeDrive.mount.replace(/\\$/, "")} (${formatBytes(biggestFreeDrive.free)} free).`
        : "";
      out.push({
        id: "stale-data",
        severity: "medium",
        title: `${formatBytes(oldBytes)} untouched for over a year`,
        detail: `${Math.round(oldShare * 100)}% of this scan hasn't changed in 12+ months — usually the easiest space to reclaim.${target}`,
        action: { kind: "cleanup", label: "🧹 Review Clean up" },
      });
    }

    // 3. Giant single file (>= 2 GB).
    const topFile = summary.topFiles[0];
    if (topFile && topFile.size >= 2 * GB) {
      out.push({
        id: `big-file-${topFile.path}`,
        severity: topFile.size >= 10 * GB ? "medium" : "tip",
        title: `Large file: ${topFile.name} (${formatBytes(topFile.size)})`,
        detail: "Check if this is an old installer, disk image, export, or recording you no longer need locally.",
        action: { kind: "reveal", path: topFile.path, label: "Show in Explorer" },
      });
    }

    // 4. Biggest concentrated space user.
    const heavy = summary.heavy[0];
    if (heavy && heavy.size >= 5 * GB) {
      out.push({
        id: `heavy-${heavy.id}`,
        severity: "tip",
        title: `Biggest folder: ${heavy.name} (${formatBytes(heavy.size)})`,
        detail: `${heavy.path} holds ${Math.round((heavy.size / (summary.total || 1)) * 100)}% of this scan.`,
        action: { kind: "openFolder", id: heavy.id, label: "Inspect folder" },
      });
    }
  }

  // 5. Always offer the safe Clean up advisor for caches & build output.
  if (!out.some(r => r.action?.kind === "cleanup")) {
    out.push({
      id: "safe-cleanup",
      severity: "tip",
      title: "Reclaim caches & build folders safely",
      detail: "Package caches (npm, pip, Cargo, Hugging Face), old Temp files, and idle build folders can be sent to the Recycle Bin without losing source code.",
      action: { kind: "cleanup", label: "🧹 Open Clean up" },
    });
  }

  return sortRecs(out).slice(0, 4);
}
