// The mini bar: a very thin (42 px), tall always-on-top column on the right edge of the screen
// (see mini_bar_rect in main.rs). Top to bottom: free space per drive as a fill
// meter, the top 3 from the last scan, what changed this week, then Rescan and
// Expand. A click anywhere else opens the full window; drag the grip to move it.
import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, Summary, Volume } from "./api";
import { compactBytes, formatBytes } from "./format";
import { LEVEL_COLORS, levelOf, mainGpu, type MemorySample } from "./memory";
import { CraneLogo } from "./Logo";

const WEEK_SECS = 7 * 86400;

export default function Mini() {
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [scanning, setScanning] = useState(false);
  const [mem, setMem] = useState<MemorySample | null>(null);

  useEffect(() => {
    api.memoryNow().then(x => x && setMem(x)).catch(() => {});
    const off = api.onMemory(setMem);
    return () => { off.then(f => f()); };
  }, []);

  useEffect(() => {
    const refresh = () => api.listVolumes().then(setVolumes).catch(() => {});
    refresh();
    api.scanSummary().then(s => s && setSummary(s)).catch(() => {});
    const t = setInterval(refresh, 30_000);
    const offs = [
      api.onStarted(() => setScanning(true)),
      api.onDone(s => { setSummary(s); setScanning(false); refresh(); }),
    ];
    return () => { clearInterval(t); offs.forEach(o => o.then(f => f())); };
  }, []);

  const now = Date.now() / 1000;
  const thisWeek = summary?.heavy.filter(h => h.newest && now - h.newest < WEEK_SECS).length ?? 0;
  return (
    <div className="mini-bar" onClick={() => api.expandMain()} title="Click to open the full window">
      {/* Edges: drag to change the width (wider shows folder names). */}
      <span className="mb-resize mb-resize-l" onMouseDown={e => { e.preventDefault(); e.stopPropagation(); getCurrentWindow().startResizeDragging("West").catch(() => {}); }} onClick={e => e.stopPropagation()} title="Drag to change the width" />
      <span className="mb-resize mb-resize-r" onMouseDown={e => { e.preventDefault(); e.stopPropagation(); getCurrentWindow().startResizeDragging("East").catch(() => {}); }} onClick={e => e.stopPropagation()} title="Drag to change the width" />
      <span className="mb-grip" data-tauri-drag-region onClick={e => e.stopPropagation()} title="Drag to move the bar anywhere on the screen">⠿</span>
      <span className="mb-logo"><CraneLogo size={24} /></span>
      {mem && (() => {
        const gpu = mainGpu(mem);
        const meters = [
          { key: "RAM", used: mem.ramUsed, limit: mem.ramTotal, tip: "RAM" },
          ...(gpu ? [{ key: "GPU", used: gpu.used, limit: gpu.total, tip: `VRAM on ${gpu.name}${gpu.temp != null ? `, ${gpu.temp} °C` : ""}` }] : []),
          { key: "MAX", used: mem.commitUsed, limit: mem.commitLimit, tip: "Memory limit (RAM + page file): programs crash when it is full" },
        ];
        return meters.map(m => {
          const lvl = levelOf(m.used, m.limit);
          const pct = m.limit ? Math.round((m.used / m.limit) * 100) : 0;
          return (
            <div key={m.key} className={`mb-mem ${lvl}`} title={`${m.tip}: ${formatBytes(m.used)} of ${formatBytes(m.limit)} (${pct} %)`}>
              <span className="mb-label">{m.key}</span>
              <span className="mb-meter small"><span style={{ height: `${pct}%`, background: LEVEL_COLORS[lvl] }} /></span>
              <b style={{ color: LEVEL_COLORS[lvl] }}>{pct}<small>%</small></b>
            </div>
          );
        });
      })()}
      <span className="mb-sep" />
      {volumes.map(v => {
        const used = (v.total - v.free) / (v.total || 1);
        const low = v.free / (v.total || 1) < 0.05;
        return (
          <div key={v.mount} className={`mb-vol${low ? " low" : ""}`} title={`${v.mount} ${formatBytes(v.free)} free of ${formatBytes(v.total)} (${Math.round(used * 100)} % used)`}>
            <b>{v.mount.replace(/\\$/, "")}</b>
            <span className="mb-meter"><span style={{ height: `${Math.round(used * 100)}%` }} /></span>
            <span className="mb-free">{compactBytes(v.free)[0]}<small>{compactBytes(v.free)[1]}</small></span>
          </div>
        );
      })}
      <span className="mb-sep" />
      {summary ? (
        <div className="mb-top">
          <span className="mb-label">Top</span>
          {summary.heavy.slice(0, 3).map((h, i) => (
            <div key={h.id} className="mb-item" title={`${h.path}\n${formatBytes(h.size)} · click to show in Explorer`} onClick={e => { e.stopPropagation(); api.reveal(h.path).catch(() => {}); }}>
              <b className="mb-rank">{i + 1}</b>
              <span className="mb-name wide-only">{h.name}</span>
              <i>{compactBytes(h.size)[0]}<small>{compactBytes(h.size)[1]}</small></i>
            </div>
          ))}
          {thisWeek > 0 && <span className="mb-week" title={`${thisWeek} of the top folders changed in the last 7 days`}>🏗{thisWeek}</span>}
        </div>
      ) : <span className="mb-muted">{scanning ? "Scanning…" : "No scan yet"}</span>}
      <span className="mb-fill" />
      <button disabled={scanning || !summary} onClick={e => { e.stopPropagation(); setScanning(true); api.rescan().catch(() => setScanning(false)); }} title="Scan the same folder again">{scanning ? "…" : "↻"}</button>
      <button className="mb-expand" onClick={e => { e.stopPropagation(); api.expandMain(); }} title="Open the full window">⤢</button>
    </div>
  );
}
