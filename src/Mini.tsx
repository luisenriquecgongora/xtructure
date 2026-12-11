// The mini bar: a thin always-on-top strip across the top of the screen (about 3 %
// of its height, see mini_bar_rect in main.rs). One line, most important first:
// free space per drive, the top 3 from the last scan, what changed this week,
// then Rescan and Expand. Drag the empty part to move it.
import { useEffect, useState } from "react";
import { api, Summary, Volume } from "./api";
import { formatBytes } from "./format";

const WEEK_SECS = 7 * 86400;

export default function Mini() {
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [scanning, setScanning] = useState(false);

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
    <div className="mini-bar" data-tauri-drag-region>
      <span className="brand" data-tauri-drag-region>XTRUCTURE</span>
      {volumes.map(v => {
        const used = (v.total - v.free) / (v.total || 1);
        const low = v.free / (v.total || 1) < 0.05;
        return (
          <span key={v.mount} className={`mb-vol${low ? " low" : ""}`} title={`${v.mount} ${formatBytes(v.free)} free of ${formatBytes(v.total)}`}>
            <b>{v.mount.replace(/\\$/, "")}</b>
            <span className="mb-meter"><span style={{ width: `${Math.round(used * 100)}%` }} /></span>
            {formatBytes(v.free)} free
          </span>
        );
      })}
      <span className="mb-sep" />
      {summary ? (
        <span className="mb-top" data-tauri-drag-region>
          {summary.heavy.slice(0, 3).map((h, i) => (
            <span key={h.id} className="mb-item" title={h.path} onClick={() => api.reveal(h.path).catch(() => {})}>
              {i + 1}. {h.name} <i>{formatBytes(h.size)}</i>
            </span>
          ))}
          {thisWeek > 0 && <span className="mb-week" title="Heavy folders changed in the last 7 days">🏗 {thisWeek} this week</span>}
        </span>
      ) : <span className="mb-muted" data-tauri-drag-region>{scanning ? "Scanning…" : "No scan yet"}</span>}
      <span className="mb-fill" data-tauri-drag-region />
      <button disabled={scanning || !summary} onClick={() => { setScanning(true); api.rescan().catch(() => setScanning(false)); }} title="Scan the same folder again">{scanning ? "…" : "↻"}</button>
      <button className="mb-expand" onClick={() => api.expandMain()} title="Open the full window">⤢</button>
    </div>
  );
}
