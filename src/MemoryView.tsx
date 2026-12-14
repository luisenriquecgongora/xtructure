// Memory view: live RAM, memory limit (RAM + page file), VRAM, disk reads, the
// loaded local models with their VRAM / RAM split (and Unload), the biggest
// programs, a history chart (10 min to 7 days) and the alert log.
import { useEffect, useState } from "react";
import { api } from "./api";
import { formatBytes } from "./format";
import {
  asShares, downsample, type Level, LEVEL_COLORS, levelOf, mainGpu, type MemoryAlert, type MemoryPoint, type MemorySample,
  modelSplit, RANGES, type RangeKey, readSpeed, topConsumers,
} from "./memory";
import { memoryRecommendations, type RecAction } from "./recommendations";
import { RecommendationsCard } from "./RecommendationsCard";
import { MemoryEngineView } from "./MemoryEngineView";
import { MemoryTanksView } from "./MemoryTanksView";
import { Tip } from "./Tip";

type MemVisual = "engine" | "gauges" | "tanks";
const MEM_VISUAL_KEY = "xtructure.mem.visual.v2";

function Gauge({ label, used, limit, note, tip, tipAlign }: { label: string; used: number; limit: number; note?: string; tip?: string; tipAlign?: "left" }) {
  const level: Level = levelOf(used, limit);
  const pct = limit ? Math.round((used / limit) * 100) : 0;
  return (
    <div className={`gauge ${level}`}>
      <div className="g-label"><span className="g-title">{label}</span>{tip && <Tip text={tip} align={tipAlign} />}</div>
      <div className="g-pct" style={{ color: LEVEL_COLORS[level] }}>{pct}%</div>
      <div className="g-bar"><span style={{ width: `${pct}%`, background: LEVEL_COLORS[level] }} /><i style={{ left: "90%" }} /></div>
      <div className="g-nums">{formatBytes(used)} of {formatBytes(limit)}</div>
      {note && <div className="g-note">{note}</div>}
    </div>
  );
}

const SERIES = [
  { key: "ram", label: "RAM", color: "#22D3EE" },
  { key: "commit", label: "Memory limit", color: "#A78BFA" },
  { key: "vram", label: "VRAM", color: "#F59E0B" },
] as const;

function Chart({ points }: { points: MemoryPoint[] }) {
  const W = 800, H = 180;
  const shares = asShares(downsample(points, 400));
  if (shares.length < 2) return <div className="chart-empty muted">Collecting… the chart fills in as samples arrive.</div>;
  const t0 = shares[0].t, t1 = shares[shares.length - 1].t || t0 + 1;
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v: number) => H - (v / 100) * H;
  const fmt = (t: number) => new Date(t * 1000).toLocaleString([], t1 - t0 > 86400 ? { weekday: "short", hour: "2-digit" } : { hour: "2-digit", minute: "2-digit" });
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        {[25, 50, 75].map(v => <line key={v} x1={0} x2={W} y1={y(v)} y2={y(v)} className="grid" />)}
        <line x1={0} x2={W} y1={y(90)} y2={y(90)} className="limit" />
        {SERIES.map(s => (
          <polyline key={s.key} fill="none" stroke={s.color} strokeWidth={2} vectorEffect="non-scaling-stroke"
            points={shares.map(p => `${x(p.t).toFixed(1)},${y(p[s.key]).toFixed(1)}`).join(" ")} />
        ))}
      </svg>
      <div className="chart-axis"><span>{fmt(t0)}</span><span className="limit-label">90 % alert line</span><span>{fmt(t1)}</span></div>
      <div className="chart-legend">{SERIES.map(s => <span key={s.key}><i style={{ background: s.color }} />{s.label}</span>)}</div>
    </div>
  );
}

export function MemoryView({ onClose }: { onClose: () => void }) {
  const [s, setS] = useState<MemorySample | null>(null);
  const [range, setRange] = useState<RangeKey>("10m");
  const [history, setHistory] = useState<MemoryPoint[]>([]);
  const [alerts, setAlerts] = useState<MemoryAlert[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [visual, setVisual] = useState<MemVisual>(() => {
    const saved = localStorage.getItem(MEM_VISUAL_KEY);
    return saved === "gauges" || saved === "tanks" ? saved : "engine";
  });
  const chooseVisual = (v: MemVisual) => { setVisual(v); localStorage.setItem(MEM_VISUAL_KEY, v); };

  useEffect(() => {
    api.memoryNow().then(x => x && setS(x)).catch(() => {});
    api.memoryAlerts().then(setAlerts).catch(() => {});
    const offs = [api.onMemory(setS), api.onMemoryAlerts(a => setAlerts(prev => [...a, ...prev].slice(0, 100)))];
    return () => { offs.forEach(o => o.then(f => f())); };
  }, []);

  // Live ranges refresh with every sample; long ranges every minute.
  useEffect(() => {
    const seconds = RANGES.find(r => r.key === range)!.seconds;
    const load = () => api.memoryHistory(seconds).then(setHistory).catch(() => {});
    load();
    const t = setInterval(load, seconds <= 3600 ? 2000 : 60_000);
    return () => clearInterval(t);
  }, [range]);

  async function unload(name: string) {
    setBusy(name);
    setError("");
    try { await api.unloadModel(name); } catch (e: any) { setError(String(e?.message || e)); } finally { setBusy(null); }
  }

  const gpu = s ? mainGpu(s) : null;
  const reading = s?.disks.map(d => ({ d, speed: readSpeed(d) })).filter(x => x.speed) ?? [];
  const recs = s ? memoryRecommendations(s) : [];

  function handleRecAction(action: RecAction) {
    if (action.kind === "unload") unload(action.model);
  }

  return (
    <main className="memory-layout">
      <section className="memory">
        <div className="cleanup-head">
          <div>
            <h2>Memory &amp; GPU</h2>
            <div className="muted">Live every 2 seconds. History stays on this computer for 7 days. You get a notification at 90 %.</div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <div className="mode-switch" role="tablist" aria-label="Memory visualization style">
              <button role="tab" aria-selected={visual === "engine"} className={visual === "engine" ? "on" : ""} onClick={() => chooseVisual("engine")} title="10-Piston Steam Engine: each cylinder is 10%. Higher usage & GPU load spins the flywheel faster and puffs more steam">⚙ Steam Engine</button>
              <button role="tab" aria-selected={visual === "gauges"} className={visual === "gauges" ? "on" : ""} onClick={() => chooseVisual("gauges")} title="Classic numeric gauge cards">📊 Gauges</button>
              <button role="tab" aria-selected={visual === "tanks"} className={visual === "tanks" ? "on" : ""} onClick={() => chooseVisual("tanks")} title="Phase-transition liquid & steam tanks">🧪 Tanks</button>
            </div>
            <button onClick={onClose}>✕ Close</button>
          </div>
        </div>
        {error && <div className="error-bar">{error}</div>}
        {!s ? <div className="muted cleanup-loading">Reading memory…</div> : (
          <div className="memory-grid">
            {visual === "engine" ? (
              <MemoryEngineView sample={s} />
            ) : visual === "tanks" ? (
              <MemoryTanksView sample={s} />
            ) : (
              <section className="gauges">
                <Gauge
                  label="RAM"
                  used={s.ramUsed}
                  limit={s.ramTotal}
                  note={(() => { const top = topConsumers(s, "ram", 1)[0]; return top ? `Biggest: ${top.name} (${formatBytes(top.bytes)})` : undefined; })()}
                  tip="Physical system memory used by running programs. Above 85–90%, Windows starts moving data to the disk page file, which feels noticeably slower."
                />
                <Gauge
                  label="Memory limit"
                  used={s.commitUsed}
                  limit={s.commitLimit}
                  note="RAM + page file. When full, programs crash."
                  tip="Windows commit charge: all memory promised to apps across physical RAM plus the disk page file. If this reaches 100%, apps fail to allocate memory or crash."
                />
                {gpu ? <Gauge
                  label={`VRAM · ${gpu.name.replace(/^NVIDIA GeForce /, "")}`}
                  used={gpu.used}
                  limit={gpu.total}
                  note={[
                    gpu.temp != null ? `${Math.round(gpu.temp)} °C` : null,
                    gpu.load != null ? `${Math.round(gpu.load)}% compute` : null,
                    (() => { const top = topConsumers(s, "gpu", 1)[0]; return top ? `Top: ${top.name} (${formatBytes(top.bytes)})` : null; })(),
                  ].filter(Boolean).join(" · ") || undefined}
                  tip="Dedicated GPU video memory (VRAM), not GPU speed. Used by AI models, 3D apps, browsers and Windows display. When full, local models spill into slower system RAM."
                  tipAlign="left"
                />
                  : <div className="gauge"><div className="g-label">VRAM <Tip align="left" text="Dedicated GPU video memory. No dedicated GPU was detected on this machine." /></div><div className="muted small">No dedicated GPU found.</div></div>}
                <div className="gauge">
                  <div className="g-label">Disk reads <Tip align="left" text="Live read speed per drive. Useful for spotting when a large AI model or game is still loading off disk." /></div>
                  {reading.length ? reading.map(({ d, speed }) => <div key={d.mount} className="g-read"><b>{d.mount.replace(/\\$/, "")}</b> {d.name} <span>{speed}</span></div>)
                    : <div className="muted small">Idle. Shows the speed while a model loads from a drive.</div>}
                </div>
              </section>
            )}

            <section className="panel-card chart-card">
              <div className="card-head">
                <h3>History</h3>
                <div className="mode-switch">{RANGES.map(r => <button key={r.key} className={range === r.key ? "on" : ""} onClick={() => setRange(r.key)}>{r.label}</button>)}</div>
              </div>
              <Chart points={history} />
            </section>

            <section className="panel-card">
              <h3>Local models {s.ollama ? <span className="muted small">· Ollama</span> : null} <Tip text="Models currently kept in memory by local Ollama. Green sits in fast GPU VRAM; red spilled into slower system RAM (CPU). Unload frees memory immediately." /></h3>
              {!s.ollama ? <div className="muted small">Ollama is not running.</div>
                : s.models.length === 0 ? <div className="muted small">No model loaded. Ollama loads one when you use it and unloads it after a few idle minutes.</div>
                : s.models.map(m => {
                  const sp = modelSplit(m);
                  return (
                    <div key={m.name} className={`model${sp.spills ? " spills" : ""}`}>
                      <div className="m-top"><b>{m.name}</b><span>{formatBytes(m.size)}</span>
                        <button disabled={busy === m.name} onClick={() => unload(m.name)} title="Unload now: frees its VRAM and RAM. It loads again the next time you use it.">{busy === m.name ? "…" : "Unload"}</button>
                      </div>
                      <div className="m-split"><span className="gpu" style={{ width: `${sp.gpuShare * 100}%` }} /><span className="cpu" /></div>
                      <div className="small">{Math.round(sp.gpuShare * 100)}% on the GPU{sp.spills ? <span className="warn-text"> · {formatBytes(sp.inRam)} in RAM, runs on the CPU (slow)</span> : " · fits in VRAM"}</div>
                    </div>
                  );
                })}
            </section>

            <section className="panel-card">
              <h3>Biggest programs <Tip align="left" text="Top applications by combined RAM and VRAM (all child processes of an app are added together)." /></h3>
              <table className="prog">
                <thead><tr><th>Program</th><th>RAM</th><th>VRAM</th></tr></thead>
                <tbody>{s.programs.slice(0, 10).map(p => (
                  <tr key={p.name}><td title={`process ${p.pid}`}>{p.name}</td><td>{formatBytes(p.ram)}</td><td className="muted">{p.vram ? formatBytes(p.vram) : "–"}</td></tr>
                ))}</tbody>
              </table>
              <div className="muted small">All processes of a program added together. To close one, use the program itself or Task Manager.</div>
            </section>
          </div>
        )}
      </section>

      <aside className="right">
        {s && <RecommendationsCard items={recs} onAction={handleRecAction} busyModel={busy} />}
        <div className="card">
          <div className="card-title">Alerts</div>
          {alerts.length === 0 ? <div className="muted small">None since XTRUCTURE started.</div> : (
            <ul className="alert-log">{alerts.map((a, i) => (
              <li key={`${a.t}-${a.kind}-${i}`}><span className="muted">{new Date(a.t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span> <b>{a.title}</b><div className="small">{a.body}</div></li>
            ))}</ul>
          )}
        </div>
      </aside>
    </main>
  );
}
