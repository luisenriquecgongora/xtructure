import { useCallback, useEffect, useState } from "react";
import { api, CityView as CityData, FolderView, ScanProgress, Summary, Volume } from "./api";
import { Treemap } from "./TreemapView";
import { CityView } from "./CityView";
import { CleanupView } from "./CleanupView";
import { MemoryView } from "./MemoryView";
import { ago, FAMILY_COLORS, familyOf, formatBytes, percent } from "./format";
import { LEVEL_COLORS, levelOf, mainGpu, type MemorySample, meterTooltip, pctOf, topConsumers } from "./memory";
import { CraneLogo } from "./Logo";
import { Tip } from "./Tip";

type ViewMode = "classic" | "city";
type Section = "storage" | "memory" | "cleanup";
// New key: City is now the default, so an older saved "classic" does not hide it.
const VIEW_KEY = "xtructure.view.v2";

type Phase = { kind: "idle" } | { kind: "scanning"; path: string; progress: ScanProgress | null } | { kind: "done" };

export default function App() {
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [home, setHome] = useState<string | null>(null);
  const [customPath, setCustomPath] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [summary, setSummary] = useState<Summary | null>(null);
  const [view, setView] = useState<FolderView | null>(null);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<ViewMode>(() => (localStorage.getItem(VIEW_KEY) === "classic" ? "classic" : "city"));
  const [city, setCity] = useState<CityData | null>(null);
  const [section, setSection] = useState<Section>("storage");
  const [mem, setMem] = useState<MemorySample | null>(null);
  const chooseMode = (m: ViewMode) => { setMode(m); localStorage.setItem(VIEW_KEY, m); };

  // The city of the open folder, loaded when the City view is on.
  useEffect(() => {
    if (mode !== "city" || !view) return;
    api.city(view.folder.id).then(setCity).catch(e => setError(String(e?.message || e)));
  }, [mode, view]);

  const open = useCallback((id: number) => {
    api.folder(id).then(setView).catch(e => setError(String(e?.message || e)));
  }, []);
  const reveal = useCallback((path: string) => {
    api.reveal(path).catch(e => setError(String(e?.message || e)));
  }, []);

  useEffect(() => {
    api.listVolumes().then(setVolumes).catch(() => {});
    api.homeFolder().then(setHome).catch(() => {});
    api.scanSummary().then(s => { if (s) { setSummary(s); setPhase({ kind: "done" }); open(0); } }).catch(() => {});
    api.memoryNow().then(x => x && setMem(x)).catch(() => {});
    const offs = [
      api.onStarted(path => setPhase(ph => (ph.kind === "scanning" ? ph : { kind: "scanning", path, progress: null }))),
      api.onProgress(p => setPhase(ph => (ph.kind === "scanning" ? { ...ph, progress: p } : ph))),
      api.onDone(s => { setSummary(s); setPhase({ kind: "done" }); open(0); }),
      api.onMemory(setMem),
      api.onOpenView(target => {
        if (target === "memory") setSection("memory");
        else if (target === "cleanup") setSection("cleanup");
        else if (target === "storage") setSection("storage");
      }),
    ];
    return () => { offs.forEach(o => o.then(f => f())); };
  }, [open]);

  async function scan(path: string) {
    setError("");
    setSection("storage");
    try {
      await api.startScan(path);
      setPhase({ kind: "scanning", path, progress: null });
    } catch (e: any) {
      setError(String(e?.message || e));
    }
  }

  const scanning = phase.kind === "scanning";
  return (
    <div className="app">
      <header className="top">
        <div className="brand"><CraneLogo size={30} /><span>XTRUCTURE</span></div>
        <div className="mode-switch nav-tabs" role="tablist" aria-label="Main view">
          <button
            role="tab"
            aria-selected={section === "storage"}
            className={section === "storage" ? "on" : ""}
            onClick={() => setSection("storage")}
            title="Storage explorer: scan drives and see which folders and files use disk space"
          >💾 Storage</button>
          <button
            role="tab"
            aria-selected={section === "memory"}
            className={`mem-btn${section === "memory" ? " on" : ""}`}
            onClick={() => setSection("memory")}
            title={mem ? `${meterTooltip("ram", mem)}\n\n${meterTooltip("gpu", mem)}` : "RAM, VRAM and the memory limit: live, history, loaded models and alerts"}
          >
            🧠 Memory
            {mem && (() => {
              const gpu = mainGpu(mem);
              const ramPct = pctOf(mem.ramUsed, mem.ramTotal);
              const ramLvl = levelOf(mem.ramUsed, mem.ramTotal);
              const gpuPct = gpu ? pctOf(gpu.used, gpu.total) : null;
              const gpuLvl = gpu ? levelOf(gpu.used, gpu.total) : "ok";
              return (
                <span className="mem-pills">
                  <span className="mem-pill" style={{ borderColor: LEVEL_COLORS[ramLvl], color: section === "memory" ? "#0B1220" : LEVEL_COLORS[ramLvl] }}>RAM {ramPct}%</span>
                  {gpuPct != null && <span className="mem-pill" style={{ borderColor: LEVEL_COLORS[gpuLvl], color: section === "memory" ? "#0B1220" : LEVEL_COLORS[gpuLvl] }}>GPU {gpuPct}%</span>}
                </span>
              );
            })()}
          </button>
          <button
            role="tab"
            aria-selected={section === "cleanup"}
            className={section === "cleanup" ? "on" : ""}
            onClick={() => setSection("cleanup")}
            title="Find files that are safe to remove (caches, old temp files, project build folders)"
          >🧹 Clean up</button>
        </div>
        <div className="scan-controls">
          {section === "storage" && (
            <>
              {volumes.map(v => (
                <button key={v.mount} disabled={scanning} onClick={() => scan(v.mount)} title={`${formatBytes(v.total - v.free)} used of ${formatBytes(v.total)}`}>
                  Scan {v.mount.replace(/\\$/, "")}
                </button>
              ))}
              {home && <button disabled={scanning} onClick={() => scan(home)} title={`Scan ${home}`}>Home</button>}
              <input className="path-input" placeholder="…or type a folder path" value={customPath} onChange={e => setCustomPath(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && customPath.trim()) scan(customPath.trim()); }} />
              {scanning ? <button className="danger" onClick={() => api.cancelScan()}>Cancel</button> : <button className="primary" disabled={!customPath.trim()} onClick={() => scan(customPath.trim())}>Scan</button>}
            </>
          )}
          <button className="mini-btn" onClick={() => api.openMini().catch(e => setError(String(e?.message || e)))} title="Shrink to the thin always-on-top mini bar. Right-click the mini bar to dock Left / Right / Top / Bottom.">▭ Mini bar</button>
        </div>
      </header>

      {error && <div className="error-bar">{error} <button className="ghost" onClick={() => setError("")}>×</button></div>}

      {scanning && (
        <div className="progress">
          <div className="progress-line"><span className="progress-tag">Building the city</span> <b>{phase.path}</b></div>
          <div className="progress-stats">
            <span><b>{(phase.progress?.files ?? 0).toLocaleString()}</b> files</span>
            <span><b>{(phase.progress?.folders ?? 0).toLocaleString()}</b> folders</span>
            <span><b>{formatBytes(phase.progress?.bytes ?? 0)}</b> found</span>
          </div>
          <div className="progress-current mono">{phase.progress?.current || "starting…"}</div>
          <div className="progress-bar"><div className="progress-fill" /></div>
        </div>
      )}

      {section === "memory" && <MemoryView onClose={() => setSection("storage")} />}

      {section === "cleanup" && <CleanupView onClose={() => setSection("storage")} />}

      {section === "storage" && !summary && !scanning && <Welcome volumes={volumes} onScan={scan} home={home} mem={mem} onOpenMemory={() => setSection("memory")} />}

      {section === "storage" && summary && view && (
        <main className="layout">
          <section className="left">
            <Trail view={view} onOpen={open} />
            <div className="folder-head">
              <div className="folder-size">{formatBytes(view.folder.size)}</div>
              <div className="muted">{view.folder.files.toLocaleString()} files · last change {ago(view.folder.newest) || "unknown"}</div>
              {view.folder.cloudBytes > 0 && <div className="muted">+ {formatBytes(view.folder.cloudBytes)} in the cloud only <Tip text="OneDrive or Google Drive files that show in Explorer but are stored online. They use no space on this disk until you open them." /></div>}
              {view.unreadable && <div className="warn">Could not read this folder (permission).</div>}
            </div>
            <ul className="folder-list">
              {view.folders.map(f => (
                <li key={f.id} onClick={() => open(f.id)} onContextMenu={e => { e.preventDefault(); reveal(f.path); }} title={`${f.path}\nRight-click to show in Explorer`}>
                  <div className="row"><span className="name">📁 {f.name}</span><span className="size">{formatBytes(f.size)}</span></div>
                  <div className="bar"><div style={{ width: percent(f.size, view.folder.size || 1).replace("<0.1%", "0%") }} /></div>
                </li>
              ))}
              {view.files.map(f => (
                <li key={`f-${f.name}`} className="file" onContextMenu={e => { e.preventDefault(); reveal(`${view.folder.path.replace(/[\\/]+$/, "")}\\${f.name}`); }}>
                  <div className="row"><span className="name"><i className="dot" style={{ background: FAMILY_COLORS[familyOf(f.name)] }} />{f.name}</span><span className="size">{formatBytes(f.size)}</span></div>
                </li>
              ))}
              {view.smallFiles > 0 && <li className="file muted"><div className="row"><span className="name">{view.smallFiles.toLocaleString()} smaller files</span><span className="size">{formatBytes(view.smallBytes)}</span></div></li>}
            </ul>
          </section>

          <section className="center">
            <div className="center-bar">
              <span className="center-label">
                Disk visualization
                <Tip text="Two ways to view the same scanned folder: 3D City turns folders into buildings (taller = bigger, cranes = changed this week). 2D Map shows flat rectangles sized by disk usage (treemap)." />
              </span>
              <div className="mode-switch" role="tablist" aria-label="Disk visualization style">
                <button role="tab" aria-selected={mode === "city"} className={mode === "city" ? "on" : ""} onClick={() => chooseMode("city")} title="3D City: each folder is a building (taller = bigger)">🏙 3D City</button>
                <button role="tab" aria-selected={mode === "classic"} className={mode === "classic" ? "on" : ""} onClick={() => chooseMode("classic")} title="2D Map: flat treemap where each rectangle's area matches its size">▦ 2D Map</button>
              </div>
            </div>
            {mode === "city" && city && city.folder.id === view.folder.id ? (
              <CityView data={city} onOpen={open} onReveal={reveal} onUp={view.trail.length ? () => open(view.trail[view.trail.length - 1].id) : null} />
            ) : mode === "city" ? (
              <div className="city loading">Building the city…</div>
            ) : (
              <>
                <Treemap view={view} onOpen={open} onReveal={reveal} />
                <Legend />
              </>
            )}
          </section>

          <aside className="right">
            {mem && <MemorySummaryCard mem={mem} onOpenMemory={() => setSection("memory")} />}

            <div className="card">
              <div className="card-title">Scan results</div>
              <div className="big">{formatBytes(summary.total)}</div>
              <div className="muted">{summary.files.toLocaleString()} files · {summary.folders.toLocaleString()} folders · {summary.seconds.toFixed(1)} s{summary.cancelled ? " · cancelled (partial)" : ""}</div>
              {summary.cloudBytes > 0 && <div className="muted">{formatBytes(summary.cloudBytes)} more is in the cloud only <Tip align="left" text="OneDrive or Google Drive files that show in Explorer but are stored online. They use no space on this disk." /></div>}
              {summary.unreadable > 0 && <div className="muted">{summary.unreadable.toLocaleString()} {summary.unreadable === 1 ? "item" : "items"} could not be read <Tip align="left" text="Windows did not allow access (usually system or other users' folders). Their size is not counted." /></div>}
            </div>

            <div className="card">
              <div className="card-title">Top 10 space users <Tip align="left" text="The folders whose own contents take the most space. A folder that is big only because one of its subfolders is big is skipped, and a folder and its parent are never both listed." /></div>
              <ol className="top10">
                {summary.heavy.map(h => (
                  <li key={h.id} onClick={() => open(h.id)} onContextMenu={e => { e.preventDefault(); reveal(h.path); }} title={`${h.path}\nClick to open · right-click to show in Explorer`}>
                    <div className="row"><span className="name">{h.name}</span><span className="size">{formatBytes(h.size)}</span></div>
                    <div className="sub mono">{h.path}</div>
                    <div className="sub">{percent(h.size, summary.total)} · last change {ago(h.newest) || "unknown"}</div>
                  </li>
                ))}
              </ol>
            </div>

            <div className="card">
              <div className="card-title">Biggest files</div>
              <ul className="files">
                {summary.topFiles.slice(0, 10).map(f => (
                  <li key={f.path} onClick={() => open(f.folderId)} onContextMenu={e => { e.preventDefault(); reveal(f.path); }} title={`${f.path}\nClick to open its folder · right-click to show in Explorer`}>
                    <div className="row"><span className="name"><i className="dot" style={{ background: FAMILY_COLORS[familyOf(f.name)] }} />{f.name}</span><span className="size">{formatBytes(f.size)}</span></div>
                  </li>
                ))}
              </ul>
            </div>

            <div className="card">
              <div className="card-title">By file type</div>
              {summary.byExt.slice(0, 8).map(([ext, size]) => (
                <div key={ext} className="row small"><span><i className="dot" style={{ background: FAMILY_COLORS[familyOf(`x.${ext}`)] }} />.{ext || "(none)"}</span><span>{formatBytes(size)}</span></div>
              ))}
            </div>

            <div className="card">
              <div className="card-title">By last change <Tip align="left" text="How much data was last changed in each period. Data untouched for over a year is a good place to look for things you no longer need." /></div>
              <AgeBar summary={summary} />
            </div>
          </aside>
        </main>
      )}
    </div>
  );
}

function MemorySummaryCard({ mem, onOpenMemory, wide }: { mem: MemorySample; onOpenMemory: () => void; wide?: boolean }) {
  const gpu = mainGpu(mem);
  const ramTop = topConsumers(mem, "ram", 1)[0];
  const gpuTop = topConsumers(mem, "gpu", 1)[0];
  const rows = [
    {
      key: "RAM",
      kind: "ram" as const,
      used: mem.ramUsed,
      limit: mem.ramTotal,
      sub: ramTop ? `Top: ${ramTop.name} (${formatBytes(ramTop.bytes)})` : `${formatBytes(mem.ramUsed)} / ${formatBytes(mem.ramTotal)}`,
    },
    ...(gpu ? [{
      key: `GPU VRAM · ${gpu.name.replace(/^NVIDIA GeForce /, "")}`,
      kind: "gpu" as const,
      used: gpu.used,
      limit: gpu.total,
      sub: [
        gpu.load != null ? `${Math.round(gpu.load)}% compute` : null,
        gpu.temp != null ? `${Math.round(gpu.temp)} °C` : null,
        gpuTop ? `Top: ${gpuTop.name} (${formatBytes(gpuTop.bytes)})` : null,
      ].filter(Boolean).join(" · ") || `${formatBytes(gpu.used)} / ${formatBytes(gpu.total)}`,
    }] : []),
    {
      key: "Memory limit",
      kind: "max" as const,
      used: mem.commitUsed,
      limit: mem.commitLimit,
      sub: `${formatBytes(mem.commitUsed)} of ${formatBytes(mem.commitLimit)} (RAM + page file)`,
    },
  ];
  return (
    <div className={`card mem-card${wide ? " mem-card-wide" : ""}`}>
      <div className="card-title row">
        <span>
          Live RAM &amp; GPU
          <Tip align="left" text="Live system memory (RAM), dedicated GPU video memory (VRAM), and Windows commit limit. Hover any bar to see which apps are using it, or open Details for 7-day history and model controls." />
        </span>
        <button className="link" onClick={onOpenMemory}>Details ›</button>
      </div>
      <div className="mem-rows">
        {rows.map(r => {
          const pct = pctOf(r.used, r.limit);
          const lvl = levelOf(r.used, r.limit);
          return (
            <div key={r.key} className="mem-row" title={meterTooltip(r.kind, mem)} onClick={onOpenMemory}>
              <div className="row small">
                <span className="name">{r.key}</span>
                <span className="size" style={{ color: LEVEL_COLORS[lvl] }}>{pct}% · {formatBytes(r.used)}</span>
              </div>
              <div className="bar"><div style={{ width: `${pct}%`, background: LEVEL_COLORS[lvl] }} /></div>
              <div className="sub">{r.sub}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Welcome({ volumes, onScan, home, mem, onOpenMemory }: { volumes: Volume[]; onScan: (p: string) => void; home: string | null; mem: MemorySample | null; onOpenMemory: () => void }) {
  return (
    <div className="welcome">
      <div className="welcome-logo"><CraneLogo size={96} /></div>
      <h1>Choose your map</h1>
      <p className="muted">Every folder becomes a building: the bigger it is, the taller it stands. XTRUCTURE only reads; nothing is moved or deleted.</p>
      {mem && <MemorySummaryCard mem={mem} onOpenMemory={onOpenMemory} wide />}
      <div className="volumes">
        {volumes.map(v => {
          const used = v.total - v.free;
          const low = v.free / (v.total || 1) < 0.05;
          return (
            <button key={v.mount} className={`volume${low ? " low" : ""}`} onClick={() => onScan(v.mount)}>
              <div className="row"><span className="volume-name">{v.mount.replace(/\\$/, "")}</span><span className="muted">{v.name}</span></div>
              <div className="meter-label"><span>Storage</span><span>{percent(used, v.total || 1)}</span></div>
              <div className="bar big"><div style={{ width: percent(used, v.total || 1).replace("<0.1%", "0%") }} /></div>
              <div className="muted">{formatBytes(used)} used · <b>{formatBytes(v.free)} free</b> of {formatBytes(v.total)}</div>
              <span className="volume-play">▶ Build this city</span>
            </button>
          );
        })}
        {home && (
          <button className="volume" onClick={() => onScan(home)}>
            <span className="volume-name">My home folder</span>
            <div className="muted mono">{home}</div>
            <span className="volume-play">▶ Build this city</span>
          </button>
        )}
      </div>
    </div>
  );
}

function Trail({ view, onOpen }: { view: FolderView; onOpen: (id: number) => void }) {
  return (
    <nav className="trail">
      {view.trail.map(t => (
        <span key={t.id}><button className="link" onClick={() => onOpen(t.id)}>{t.name}</button><span className="sep">›</span></span>
      ))}
      <b>{view.folder.name}</b>
    </nav>
  );
}

function AgeBar({ summary }: { summary: Summary }) {
  const a = summary.byAge;
  const total = a.month + a.halfYear + a.year + a.older || 1;
  const parts: [string, number, string][] = [
    ["Last 30 days", a.month, "#2F7A4F"],
    ["1–6 months", a.halfYear, "#2F5DA9"],
    ["6–12 months", a.year, "#CA8A04"],
    ["Over a year", a.older, "#B42318"],
  ];
  return (
    <div>
      <div className="stack">{parts.map(([l, v, c]) => <div key={l} style={{ width: `${(v / total) * 100}%`, background: c }} title={`${l}: ${formatBytes(v)}`} />)}</div>
      {parts.map(([l, v, c]) => <div key={l} className="row small"><span><i className="dot" style={{ background: c }} />{l}</span><span>{formatBytes(v)}</span></div>)}
    </div>
  );
}

function Legend() {
  const items: [string, string][] = [["Folder", FAMILY_COLORS.folder], ["Video", FAMILY_COLORS.video], ["Audio", FAMILY_COLORS.audio], ["Image", FAMILY_COLORS.image], ["Archive / installer", FAMILY_COLORS.archive], ["Code / build", FAMILY_COLORS.code], ["Program", FAMILY_COLORS.binary], ["Disk image / DB / log", FAMILY_COLORS.disk], ["Document", FAMILY_COLORS.document], ["Small files", FAMILY_COLORS.small]];
  return <div className="legend">{items.map(([l, c]) => <span key={l}><i className="dot" style={{ background: c }} />{l}</span>)}</div>;
}
