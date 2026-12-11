// The mini window: a small always-on-top HUD, like a game minimap. Free space per
// drive, the last scan's top 5, and buttons to rescan or expand to the full window.
import { useEffect, useState } from "react";
import { api, Summary, Volume } from "./api";
import { formatBytes, percent } from "./format";

export default function Mini() {
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [scanning, setScanning] = useState(false);
  const [doneAt, setDoneAt] = useState<number | null>(null);
  const [, tick] = useState(0);

  useEffect(() => {
    const refresh = () => api.listVolumes().then(setVolumes).catch(() => {});
    refresh();
    api.scanSummary().then(s => { if (s) { setSummary(s); setDoneAt(Date.now()); } }).catch(() => {});
    const t = setInterval(() => { refresh(); tick(x => x + 1); }, 30_000);
    const offs = [
      api.onStarted(() => setScanning(true)),
      api.onDone(s => { setSummary(s); setScanning(false); setDoneAt(Date.now()); refresh(); }),
    ];
    return () => { clearInterval(t); offs.forEach(o => o.then(f => f())); };
  }, []);

  const mins = doneAt ? Math.round((Date.now() - doneAt) / 60000) : null;
  return (
    <div className="mini">
      <div className="mini-head">
        <span className="brand">XTRUCTURE</span>
        <button className="mini-expand" onClick={() => api.expandMain()} title="Open the full window">⤢ Expand</button>
      </div>
      {volumes.map(v => {
        const low = v.free / (v.total || 1) < 0.05;
        return (
          <div key={v.mount} className="mini-vol">
            <div className="row"><b>{v.mount}</b><span className={low ? "low" : ""}>{formatBytes(v.free)} free</span></div>
            <div className="bar"><div style={{ width: percent(v.total - v.free, v.total || 1).replace("<0.1%", "0%"), background: low ? "var(--red)" : undefined }} /></div>
          </div>
        );
      })}
      <div className="mini-title">Top 5 {summary ? `· ${summary.root}` : ""}</div>
      {summary ? (
        <ol className="mini-top">
          {summary.heavy.slice(0, 5).map(h => (
            <li key={h.id} title={h.path} onClick={() => api.reveal(h.path).catch(() => {})}>
              <span className="name">{h.name}</span><span className="size">{formatBytes(h.size)}</span>
            </li>
          ))}
        </ol>
      ) : <div className="muted small">No scan yet.</div>}
      <div className="mini-foot">
        <span className="muted">{scanning ? "Scanning…" : mins == null ? "" : mins < 1 ? "Scanned just now" : `Scanned ${mins} min ago`}</span>
        <button disabled={scanning || !summary} onClick={() => { setScanning(true); api.rescan().catch(() => setScanning(false)); }}>↻ Rescan</button>
      </div>
    </div>
  );
}
