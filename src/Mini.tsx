// The mini bar: a super-thin (34 px), tall always-on-top column on the right edge
// of the screen (see mini_bar_rect in main.rs). Top to bottom: live RAM / GPU VRAM
// / Commit meters (with "why" breakdown tooltips; click opens Memory), free space
// per drive, top 3 folders from the last scan, Rescan, and Expand.
import { useEffect, useRef, useState } from "react";
import { api, type DockEdge, Summary, Volume } from "./api";
import { compactBytes, formatBytes } from "./format";
import { appStateSummary, LEVEL_COLORS, levelOf, mainGpu, type MemorySample, type MeterKind, meterTooltip, pctOf } from "./memory";
import { CraneLogo } from "./Logo";

const WEEK_SECS = 7 * 86400;
const THIN_WIDTH = 20;
const WIDE_WIDTH = 148;

export default function Mini() {
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [scanning, setScanning] = useState(false);
  const [mem, setMem] = useState<MemorySample | null>(null);
  const [dock, setDock] = useState<DockEdge>("right");
  const dragRef = useRef<{ edge: "left" | "right" | "top" | "bottom"; startPos: number; startSize: number; raf: number | null; nextSize: number } | null>(null);

  useEffect(() => {
    api.memoryNow().then(x => x && setMem(x)).catch(() => {});
    api.getMiniDock().then(setDock).catch(() => {});
    const offs = [api.onMemory(setMem), api.onMiniDock(setDock)];
    return () => { offs.forEach(o => o.then(f => f())); };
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

  function startEdgeResize(edge: "left" | "right" | "top" | "bottom", e: React.PointerEvent<HTMLSpanElement>) {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const horizontal = edge === "left" || edge === "right";
    const startPos = horizontal ? e.screenX : e.screenY;
    const startSize = horizontal ? window.innerWidth : window.innerHeight;
    dragRef.current = { edge, startPos, startSize, raf: null, nextSize: startSize };
  }

  function moveEdgeResize(e: React.PointerEvent<HTMLSpanElement>) {
    const d = dragRef.current;
    if (!d) return;
    e.stopPropagation();
    const horizontal = d.edge === "left" || d.edge === "right";
    const delta = (horizontal ? e.screenX : e.screenY) - d.startPos;
    const invert = d.edge === "left" || d.edge === "top";
    d.nextSize = invert ? d.startSize - delta : d.startSize + delta;
    if (d.raf == null) {
      d.raf = requestAnimationFrame(() => {
        const cur = dragRef.current;
        if (!cur) return;
        cur.raf = null;
        if (cur.edge === "left" || cur.edge === "right") {
          api.setMiniWidth(cur.nextSize, cur.edge === "left").catch(() => {});
        } else {
          api.setMiniHeight(cur.nextSize, cur.edge === "top").catch(() => {});
        }
      });
    }
  }

  function endEdgeResize(e: React.PointerEvent<HTMLSpanElement>) {
    const d = dragRef.current;
    if (!d) return;
    e.stopPropagation();
    if (d.raf != null) cancelAnimationFrame(d.raf);
    dragRef.current = null;
  }

  function toggleWidth(edge: "left" | "right", e: React.MouseEvent) {
    e.stopPropagation();
    const target = window.innerWidth >= 90 ? THIN_WIDTH : WIDE_WIDTH;
    api.setMiniWidth(target, edge === "left").catch(() => {});
  }

  const now = Date.now() / 1000;
  const thisWeek = summary?.heavy.filter(h => h.newest && now - h.newest < WEEK_SECS).length ?? 0;
  const horiz = dock === "top" || dock === "bottom";
  const meterStyle = (pct: number, background?: string) => (horiz ? { width: `${pct}%`, height: "100%", ...(background ? { background } : {}) } : { height: `${pct}%`, ...(background ? { background } : {}) });
  return (
    <div
      className={`mini-bar dock-${dock}${horiz ? " horizontal" : ""}`}
      onClick={() => api.expandMain("storage")}
      onContextMenu={e => { e.preventDefault(); api.showMiniMenu().catch(() => {}); }}
      title="Click to open full window · Right-click to dock Left / Right / Top / Bottom"
    >
      {/* Edges: drag to resize width without Win32 thick frame; double-click toggles thin/wide. */}
      <span
        className="mb-resize mb-resize-l"
        onPointerDown={e => startEdgeResize("left", e)}
        onPointerMove={moveEdgeResize}
        onPointerUp={endEdgeResize}
        onPointerCancel={endEdgeResize}
        onDoubleClick={e => toggleWidth("left", e)}
        onClick={e => e.stopPropagation()}
        title="Drag to resize width · Double-click to toggle thin / wide"
      />
      <span
        className="mb-resize mb-resize-r"
        onPointerDown={e => startEdgeResize("right", e)}
        onPointerMove={moveEdgeResize}
        onPointerUp={endEdgeResize}
        onPointerCancel={endEdgeResize}
        onDoubleClick={e => toggleWidth("right", e)}
        onClick={e => e.stopPropagation()}
        title="Drag to resize width · Double-click to toggle thin / wide"
      />
      <span
        className="mb-resize-v mb-resize-t"
        onPointerDown={e => startEdgeResize("top", e)}
        onPointerMove={moveEdgeResize}
        onPointerUp={endEdgeResize}
        onPointerCancel={endEdgeResize}
        onClick={e => e.stopPropagation()}
        title="Drag to resize height"
      />
      <span
        className="mb-resize-v mb-resize-b"
        onPointerDown={e => startEdgeResize("bottom", e)}
        onPointerMove={moveEdgeResize}
        onPointerUp={endEdgeResize}
        onPointerCancel={endEdgeResize}
        onClick={e => e.stopPropagation()}
        title="Drag to resize height"
      />
      <span className="mb-grip" data-tauri-drag-region onClick={e => e.stopPropagation()} title="Drag to move the bar anywhere on the screen">⠿</span>
      <span className="mb-logo" title={appStateSummary(mem, scanning, Boolean(summary))}><CraneLogo size={14} /></span>
      <div className="mb-body">
        {mem && (() => {
          const gpu = mainGpu(mem);
          const meters: { key: string; kind: MeterKind; used: number; limit: number }[] = [
            { key: "RAM", kind: "ram", used: mem.ramUsed, limit: mem.ramTotal },
            ...(gpu ? [{ key: "GPU", kind: "gpu" as const, used: gpu.used, limit: gpu.total }] : []),
            { key: "MAX", kind: "max", used: mem.commitUsed, limit: mem.commitLimit },
          ];
          return meters.map(m => {
            const lvl = levelOf(m.used, m.limit);
            const pct = pctOf(m.used, m.limit);
            const [amt, unit] = compactBytes(m.used);
            const shortUnit = unit.length > 1 ? unit[0] : unit;
            const unitTail = unit.length > 1 ? unit.slice(1) : "";
            return (
              <div
                key={m.key}
                className={`mb-mem ${lvl}`}
                onClick={e => { e.stopPropagation(); api.expandMain("memory"); }}
                title={meterTooltip(m.kind, mem)}
              >
                <span className="mb-label">{m.key}</span>
                <span className="mb-meter small"><span style={meterStyle(pct, LEVEL_COLORS[lvl])} /></span>
                <b style={{ color: LEVEL_COLORS[lvl] }}>{pct}<small>%</small></b>
                <span className="mb-bytes">{amt}<small>{shortUnit}{unitTail && <span className="mb-unit-tail">{unitTail}</span>}</small></span>
              </div>
            );
          });
        })()}
        <span className="mb-sep" />
        {volumes.map(v => {
          const used = (v.total - v.free) / (v.total || 1);
          const low = v.free / (v.total || 1) < 0.05;
          return (
            <div key={v.mount} className={`mb-vol${low ? " low" : ""}`} title={`Drive ${v.mount}${v.name ? ` (${v.name})` : ""}\n${formatBytes(v.free)} free of ${formatBytes(v.total)} (${Math.round(used * 100)}% used)${low ? "\nLow space (<5% free)" : ""}\nClick to open Storage view`}>
              <b>{v.mount.replace(/\\$/, "")}</b>
              <span className="mb-meter"><span style={meterStyle(Math.round(used * 100))} /></span>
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
        ) : <span className="mb-muted">{scanning ? "Scanning…" : "No scan"}</span>}
      </div>
      <div className="mb-actions">
        <button disabled={scanning || !summary} onClick={e => { e.stopPropagation(); setScanning(true); api.rescan().catch(() => setScanning(false)); }} title="Scan the same folder again">{scanning ? "…" : "↻"}</button>
        <button className="mb-minimize" onClick={e => { e.stopPropagation(); api.minimizeMini().catch(() => {}); }} title="Minimize to the taskbar · click XTRUCTURE on the taskbar to bring the bar back">–</button>
        <button className="mb-expand" onClick={e => { e.stopPropagation(); api.expandMain("storage"); }} title="Open the full window">⤢</button>
      </div>
    </div>
  );
}
