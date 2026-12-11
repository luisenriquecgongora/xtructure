// The mini bar: a very thin (42 px), tall always-on-top column on the right edge of the screen
// (see mini_bar_rect in main.rs). Top to bottom: free space per drive as a fill
// meter, the top 3 from the last scan, what changed this week, then Rescan and
// Expand. A click anywhere else opens the full window; drag the grip to move it.
import { useEffect, useState } from "react";
import { api, Summary, Volume } from "./api";
import { compactBytes, formatBytes } from "./format";
import { CraneLogo } from "./Logo";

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
    <div className="mini-bar" onClick={() => api.expandMain()} title="Click to open the full window">
      <span className="mb-grip" data-tauri-drag-region onClick={e => e.stopPropagation()} title="Drag to move the bar">⋯</span>
      <span className="mb-logo"><CraneLogo size={24} /></span>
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
