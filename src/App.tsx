import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, CachedScanInfo, CityView as ApiCityView, FolderView, GrowthDiff, PeekView, ScanProgress, SearchHit, Summary, Volume } from "./api";
import { buildSystemCity, type CityData } from "./city";
import { Treemap } from "./TreemapView";
import { CityView } from "./CityView";
import { CleanupView } from "./CleanupView";
import { GuideView } from "./GuideView";
import { MemoryView } from "./MemoryView";
import { ago, FAMILY_COLORS, familyOf, formatBytes, percent } from "./format";
import { LEVEL_COLORS, levelOf, mainGpu, type MemorySample, meterTooltip, pctOf, topConsumers } from "./memory";
import { type RecAction, type Recommendation, storageRecommendations } from "./recommendations";
import { RecommendationsCard } from "./RecommendationsCard";
import { CraneLogo } from "./Logo";
import { Tip } from "./Tip";

type ViewMode = "classic" | "city";
type Section = "storage" | "memory" | "cleanup" | "guide";
// New key: City is now the default, so an older saved "classic" does not hide it.
const VIEW_KEY = "xtructure.view.v2";

type Phase = { kind: "idle" } | { kind: "scanning"; path: string; progress: ScanProgress | null } | { kind: "done" };

export default function App() {
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [cached, setCached] = useState<CachedScanInfo[]>([]);
  const [home, setHome] = useState<string | null>(null);
  const [customPath, setCustomPath] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [summary, setSummary] = useState<Summary | null>(null);
  const [growth, setGrowth] = useState<GrowthDiff | null>(null);
  const [view, setView] = useState<FolderView | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [searchInputRef] = [useRef<HTMLInputElement>(null)];
  const openIdRef = useRef(0);
  const [peek, setPeek] = useState<PeekView | null>(null);
  const [showOverview, setShowOverview] = useState(true);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<ViewMode>(() => (localStorage.getItem(VIEW_KEY) === "classic" ? "classic" : "city"));
  const [city, setCity] = useState<ApiCityView | null>(null);
  const [section, setSection] = useState<Section>("storage");
  const [mem, setMem] = useState<MemorySample | null>(null);
  const chooseMode = (m: ViewMode) => { setMode(m); localStorage.setItem(VIEW_KEY, m); };

  // The city of the open folder, loaded when the City view is on.
  useEffect(() => {
    if (mode !== "city" || !view) return;
    api.city(view.folder.id).then(setCity).catch(e => setError(String(e?.message || e)));
  }, [mode, view]);

  const open = useCallback((id: number) => {
    openIdRef.current = id;
    api.folder(id).then(setView).catch(e => {
      if (id !== 0) { openIdRef.current = 0; api.folder(0).then(setView).catch(() => {}); }
      else setError(String(e?.message || e));
    });
  }, []);
  const reveal = useCallback((path: string) => {
    api.reveal(path).catch(e => setError(String(e?.message || e)));
  }, []);

  useEffect(() => {
    api.listVolumes().then(setVolumes).catch(() => {});
    api.cachedScans().then(setCached).catch(() => {});
    api.homeFolder().then(setHome).catch(() => {});
    api.scanSummary().then(s => { if (s) { setSummary(s); setPhase({ kind: "done" }); setShowOverview(false); open(0); api.scanGrowth().then(setGrowth).catch(() => {}); } }).catch(() => {});
    api.memoryNow().then(x => x && setMem(x)).catch(() => {});
    const offs = [
      api.onStarted(path => { openIdRef.current = 0; setPhase(ph => (ph.kind === "scanning" ? ph : { kind: "scanning", path, progress: null })); }),
      api.onProgress(p => setPhase(ph => (ph.kind === "scanning" ? { ...ph, progress: p } : ph))),
      api.onSnapshot(s => { setSummary(s); setShowOverview(false); setPeek(null); open(openIdRef.current); }),
      api.onDone(s => { setSummary(s); setPhase({ kind: "done" }); setShowOverview(false); setPeek(null); setSearchQuery(""); setSearchHits([]); open(openIdRef.current); api.cachedScans().then(setCached).catch(() => {}); api.scanGrowth().then(setGrowth).catch(() => {}); }),
      api.onMemory(setMem),
      api.onOpenView(target => {
        if (target === "memory") setSection("memory");
        else if (target === "cleanup") setSection("cleanup");
        else if (target === "guide") setSection("guide");
        else if (target === "storage") setSection("storage");
      }),
    ];
    return () => { offs.forEach(o => o.then(f => f())); };
  }, [open]);

  // Live instant search over the cached scan arena.
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q || !summary) { setSearchHits([]); return; }
    const t = setTimeout(() => {
      api.searchScan(q).then(setSearchHits).catch(() => {});
    }, 80);
    return () => clearTimeout(t);
  }, [searchQuery, summary]);

  // Ctrl+K focuses scan search; F1 toggles the offline Field Guide / Wiki.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F1") {
        e.preventDefault();
        setSection(s => (s === "guide" ? "storage" : "guide"));
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && section === "storage" && summary && !showOverview) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [section, summary, showOverview]);

  async function scan(path: string, force = false) {
    setError("");
    setSection("storage");
    try {
      await api.startScan(path, force);
    } catch (e: any) {
      setError(String(e?.message || e));
    }
  }

  const cachedAt = useCallback((mount: string): number | null => {
    const norm = (p: string) => {
      const t = p.trim();
      if (t === "/") return "/";
      return t.toLowerCase().replace(/\//g, "\\").replace(/\\+$/, "");
    };
    const hit = cached.find(c => norm(c.path) === norm(mount));
    return hit ? hit.scannedAt : null;
  }, [cached]);

  /**
   * On-demand open: if a cached scan already exists for `path`, open its full
   * 3D City / 2D Map in 0 ms; otherwise open an instant (< 5 ms) single-level
   * folder browser so the user never triggers an unexpected full-disk crawl.
   */
  async function browseOrOpen(path: string) {
    setError("");
    setSection("storage");
    if (cachedAt(path) != null) {
      setPeek(null);
      return scan(path, false);
    }
    try {
      const p = await api.peekFolder(path);
      setPeek(p);
      setShowOverview(false);
    } catch (e: any) {
      setError(String(e?.message || e));
    }
  }

  const sysOverview = useMemo(() => buildSystemCity(volumes), [volumes]);
  const sysFolderView = useMemo<FolderView>(() => {
    const totalUsed = volumes.reduce((s, v) => s + Math.max(0, v.total - v.free), 0);
    return {
      folder: { id: 0, name: "This PC (All Drives)", path: "This PC", size: totalUsed, files: 0, cloudBytes: 0, newest: 0, hasChildren: volumes.length > 0 },
      trail: [],
      folders: volumes.map((v, i) => ({
        id: i + 1,
        name: v.name ? `${v.mount.replace(/\\$/, "")} · ${v.name}` : v.mount.replace(/\\$/, ""),
        path: v.mount,
        size: Math.max(0, v.total - v.free),
        files: 0,
        cloudBytes: 0,
        newest: 0,
        hasChildren: true,
      })),
      files: [],
      smallBytes: 0,
      smallFiles: 0,
      unreadable: false,
    };
  }, [volumes]);
  const openDriveFromOverview = useCallback((id: number) => {
    const mount = sysOverview.mountById[id];
    if (mount) browseOrOpen(mount);
  }, [sysOverview, cached]);
  const storageRecs = useMemo(
    () => storageRecommendations(volumes, showOverview ? null : summary),
    [volumes, summary, showOverview]
  );
  const handleStorageRec = useCallback((action: RecAction) => {
    if (action.kind === "cleanup") setSection("cleanup");
    else if (action.kind === "scan") scan(action.path);
    else if (action.kind === "openFolder") open(action.id);
    else if (action.kind === "reveal") reveal(action.path);
  }, [open, reveal]);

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
          <button
            role="tab"
            aria-selected={section === "guide"}
            className={section === "guide" ? "on" : ""}
            onClick={() => setSection("guide")}
            title="Offline Field Guide & Wiki: what the Steam Engine, 3D City, Mini Bar, and Recommendations represent (F1)"
          >📖 Guide</button>
        </div>
        <div className="scan-controls">
          {section === "storage" && (
            <>
              {volumes.map(v => {
                const ts = cachedAt(v.mount);
                return (
                  <button key={v.mount} disabled={scanning} onClick={() => browseOrOpen(v.mount)} title={`${formatBytes(v.total - v.free)} used of ${formatBytes(v.total)}${ts ? ` · Cached (${ago(ts) || "recent"}) — opens instantly` : " · Opens instantly on-demand (browse first, scan when ready)"}`}>
                    {ts ? "⚡ " : "📁 "}{v.mount.replace(/\\$/, "")}
                  </button>
                );
              })}
              {home && <button disabled={scanning} onClick={() => browseOrOpen(home)} title={`Browse or open ${home}${cachedAt(home) ? " (cached — opens instantly)" : " (instant browse)"}`}>{cachedAt(home) ? "⚡ Home" : "📁 Home"}</button>}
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
          <div className="progress-line"><span className="progress-tag">Building the city</span> <b>{phase.path}</b> <span className="muted small">· live 3D map updates every 1.5 s</span></div>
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

      {section === "guide" && <GuideView onClose={() => setSection("storage")} onNavigate={t => setSection(t)} />}

      {section === "storage" && (showOverview || (!peek && (!summary || !view))) && (
        <SystemOverview
          volumes={volumes}
          home={home}
          mem={mem}
          mode={mode}
          chooseMode={chooseMode}
          city={sysOverview.city}
          folderView={sysFolderView}
          scanning={scanning}
          hasLastScan={Boolean(summary && view)}
          onOpenPath={browseOrOpen}
          onScan={scan}
          onOpenDrive={openDriveFromOverview}
          onReveal={reveal}
          onOpenMemory={() => setSection("memory")}
          onReturnToScan={() => { setPeek(null); setShowOverview(false); }}
          cachedAt={cachedAt}
          recs={storageRecs}
          onRecAction={handleStorageRec}
        />
      )}

      {section === "storage" && !showOverview && peek && (
        <PeekBrowser
          peek={peek}
          scanning={scanning}
          mem={mem}
          recs={storageRecs}
          onBrowse={browseOrOpen}
          onScan={p => scan(p, false)}
          onReveal={reveal}
          onBackToPc={() => { setPeek(null); setShowOverview(true); }}
          onOpenMemory={() => setSection("memory")}
          onRecAction={handleStorageRec}
        />
      )}

      {section === "storage" && !showOverview && !peek && summary && view && (
        <main className="layout">
          <section className="left">
            <Trail view={view} onOpen={open} onSystem={() => setShowOverview(true)} />
            <div className="scan-search">
              <input
                ref={searchInputRef}
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search folders & files… (Ctrl+K)"
                title="Instant search across all folders and files >= 1 MB in this scan"
              />
              {searchQuery && <button className="ghost" onClick={() => setSearchQuery("")} title="Clear search">×</button>}
            </div>
            {searchQuery.trim() ? (
              <ul className="folder-list search-results">
                {searchHits.length === 0 ? (
                  <li className="file muted">No matching folders or files (&gt;= 1 MB).</li>
                ) : searchHits.map(h => (
                  <li
                    key={`${h.kind}-${h.path}`}
                    onClick={() => { open(h.folderId); setSearchQuery(""); }}
                    onContextMenu={e => { e.preventDefault(); reveal(h.path); }}
                    title={`${h.path}\nClick to open folder · Right-click to show in Explorer`}
                  >
                    <div className="row">
                      <span className="name">{h.kind === "folder" ? "📁 " : <i className="dot" style={{ background: FAMILY_COLORS[familyOf(h.name)] }} />}{h.name}</span>
                      <span className="size">{formatBytes(h.size)}</span>
                    </div>
                    <div className="muted small mono" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.path}</div>
                  </li>
                ))}
              </ul>
            ) : (
              <>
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
                  {view.files.map(f => {
                    const sep = view.folder.path.includes("\\") ? "\\" : "/";
                    return (
                      <li key={`f-${f.name}`} className="file" onContextMenu={e => { e.preventDefault(); reveal(`${view.folder.path.replace(/[\\/]+$/, "")}${sep}${f.name}`); }}>
                        <div className="row"><span className="name"><i className="dot" style={{ background: FAMILY_COLORS[familyOf(f.name)] }} />{f.name}</span><span className="size">{formatBytes(f.size)}</span></div>
                      </li>
                    );
                  })}
                  {view.smallFiles > 0 && <li className="file muted"><div className="row"><span className="name">{view.smallFiles.toLocaleString()} smaller files</span><span className="size">{formatBytes(view.smallBytes)}</span></div></li>}
                </ul>
              </>
            )}
          </section>

          <section className="center">
            <div className="center-bar">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button className="back-btn" onClick={() => setShowOverview(true)} title="Return to the whole-computer view (This PC · All Drives)">← This PC</button>
                <button className="back-btn" disabled={scanning} onClick={() => scan(summary.root, true)} title={`Force a fresh disk scan of ${summary.root}`}>↻ Refresh</button>
                <span className="center-label">
                  Disk visualization
                  <Tip text="Two ways to view the same scanned folder: 3D City turns folders into buildings (click to inspect, double-click to enter). 2D Map shows flat rectangles sized by disk usage (treemap)." />
                </span>
              </div>
              <div className="mode-switch" role="tablist" aria-label="Disk visualization style">
                <button role="tab" aria-selected={mode === "city"} className={mode === "city" ? "on" : ""} onClick={() => chooseMode("city")} title="3D City: each folder is a building (taller = bigger)">🏙 3D City</button>
                <button role="tab" aria-selected={mode === "classic"} className={mode === "classic" ? "on" : ""} onClick={() => chooseMode("classic")} title="2D Map: flat treemap where each rectangle's area matches its size">▦ 2D Map</button>
              </div>
            </div>
            {mode === "city" && city && city.folder.id === view.folder.id ? (
              <CityView data={city} onOpen={open} onReveal={reveal} onUp={view.trail.length ? () => open(view.trail[view.trail.length - 1].id) : () => setShowOverview(true)} />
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
            <RecommendationsCard items={storageRecs} onAction={handleStorageRec} />
            {mem && <MemorySummaryCard mem={mem} onOpenMemory={() => setSection("memory")} />}

            <div className="card">
              <div className="card-title row">
                <span>Scan results</span>
                {summary.scannedAt ? <span className="muted" style={{ fontSize: 10, textTransform: "none", letterSpacing: 0 }}>cached {ago(summary.scannedAt) || "just now"}</span> : null}
              </div>
              <div className="big">{formatBytes(summary.total)}</div>
              <div className="muted">{summary.files.toLocaleString()} files · {summary.folders.toLocaleString()} folders · {summary.seconds.toFixed(1)} s{summary.cancelled ? " · cancelled (partial)" : ""}</div>
              {summary.cloudBytes > 0 && <div className="muted">{formatBytes(summary.cloudBytes)} more is in the cloud only <Tip align="left" text="OneDrive or Google Drive files that show in Explorer but are stored online. They use no space on this disk." /></div>}
              {summary.unreadable > 0 && <div className="muted">{summary.unreadable.toLocaleString()} {summary.unreadable === 1 ? "item" : "items"} could not be read <Tip align="left" text="Windows did not allow access (usually system or other users' folders). Their size is not counted." /></div>}
            </div>

            {growth && (growth.grew.length > 0 || growth.shrank.length > 0) && (
              <div className="card">
                <div className="card-title row">
                  <span>📈 What changed <Tip align="left" text="Difference between this scan and the previous cached snapshot of the same drive. Click any folder to jump straight to it." /></span>
                  <span className="muted" style={{ fontSize: 10, textTransform: "none", letterSpacing: 0 }}>vs {ago(growth.prevScannedAt) || "prior scan"}</span>
                </div>
                <div className={`growth-net ${growth.deltaTotal >= 0 ? "up" : "down"}`}>
                  {growth.deltaTotal >= 0 ? "+" : "−"}{formatBytes(Math.abs(growth.deltaTotal))} net
                </div>
                {growth.grew.length > 0 && (
                  <ul className="files">
                    {growth.grew.map(g => (
                      <li key={`g-${g.id}`} onClick={() => open(g.id)} onContextMenu={e => { e.preventDefault(); reveal(g.path); }} title={`${g.path}\nNow ${formatBytes(g.current)} · Click to open`}>
                        <div className="row small"><span className="name">▲ {g.name}</span><span className="growth-up">+{formatBytes(g.delta)}</span></div>
                      </li>
                    ))}
                  </ul>
                )}
                {growth.shrank.length > 0 && (
                  <ul className="files">
                    {growth.shrank.map(g => (
                      <li key={`s-${g.id}`} onClick={() => open(g.id)} onContextMenu={e => { e.preventDefault(); reveal(g.path); }} title={`${g.path}\nNow ${formatBytes(g.current)} · Click to open`}>
                        <div className="row small"><span className="name">▼ {g.name}</span><span className="growth-down">−{formatBytes(Math.abs(g.delta))}</span></div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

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

function PeekBrowser({
  peek, scanning, mem, recs, onBrowse, onScan, onReveal, onBackToPc, onOpenMemory, onRecAction,
}: {
  peek: PeekView;
  scanning: boolean;
  mem: MemorySample | null;
  recs: Recommendation[];
  onBrowse: (path: string) => void;
  onScan: (path: string) => void;
  onReveal: (path: string) => void;
  onBackToPc: () => void;
  onOpenMemory: () => void;
  onRecAction: (a: RecAction) => void;
}) {
  return (
    <main className="layout">
      <section className="left">
        <nav className="trail">
          <span><button className="link" onClick={onBackToPc}>This PC</button><span className="sep">›</span></span>
          {peek.parent && <span><button className="link" onClick={() => onBrowse(peek.parent!)}>↑ Up</button><span className="sep">›</span></span>}
          <b>{peek.name}</b>
        </nav>
        <div className="folder-head">
          <div className="mono small" style={{ overflow: "hidden", textOverflow: "ellipsis" }} title={peek.path}>{peek.path}</div>
          <div className="muted small" style={{ marginTop: 4 }}>{peek.folders.length} folders · {peek.files.length} files (instant browse — no disk crawl)</div>
          {peek.unreadable && <div className="warn">Could not read this folder (permission).</div>}
        </div>
        <ul className="folder-list">
          {peek.folders.map(f => (
            <li key={f.path} onClick={() => onBrowse(f.path)} onContextMenu={e => { e.preventDefault(); onReveal(f.path); }} title={`${f.path}\nClick to browse instantly · Right-click to reveal`}>
              <div className="row"><span className="name">📁 {f.name}</span><span className="muted small">›</span></div>
            </li>
          ))}
          {peek.files.map(f => (
            <li key={f.path} className="file" onContextMenu={e => { e.preventDefault(); onReveal(f.path); }}>
              <div className="row"><span className="name"><i className="dot" style={{ background: FAMILY_COLORS[familyOf(f.name)] }} />{f.name}</span><span className="size">{formatBytes(f.size)}</span></div>
            </li>
          ))}
        </ul>
      </section>

      <section className="center">
        <div className="center-bar">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button className="back-btn" onClick={onBackToPc}>← This PC</button>
            {peek.parent && <button className="back-btn" onClick={() => onBrowse(peek.parent!)}>↑ Up</button>}
            <span className="center-label">On-demand browse · {peek.path}</span>
          </div>
          <button className="primary" disabled={scanning} onClick={() => onScan(peek.path)}>▶ Scan &amp; Map {peek.name}</button>
        </div>
        <div className="peek-stage">
          <div className="peek-hero">
            <h3>On-demand view of <span className="mono">{peek.path}</span></h3>
            <p className="muted">Browse directly to any subfolder below without scanning the entire drive — then click <b>Scan &amp; Map</b> only on the exact folder you want to visualize in 3D City / 2D Map (results are cached for instant reopen).</p>
            <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap", marginTop: 10 }}>
              <button className="primary" disabled={scanning} onClick={() => onScan(peek.path)}>▶ Scan &amp; Map {peek.name}</button>
              <button onClick={() => onReveal(peek.path)}>↗ Show in File Manager</button>
            </div>
          </div>
          {peek.folders.length > 0 && (
            <div className="peek-grid">
              {peek.folders.map(f => (
                <div key={f.path} className="peek-tile" onClick={() => onBrowse(f.path)} onDoubleClick={() => onScan(f.path)} title={`Click to open ${f.name} · Double-click to scan & map ${f.name}`}>
                  <div className="row"><span className="name">📁 <b>{f.name}</b></span></div>
                  <div className="peek-tile-actions">
                    <button className="link" onClick={e => { e.stopPropagation(); onBrowse(f.path); }}>Browse ›</button>
                    <button className="link" disabled={scanning} onClick={e => { e.stopPropagation(); onScan(f.path); }}>▶ Scan</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <aside className="right">
        <RecommendationsCard items={recs} onAction={onRecAction} />
        {mem && <MemorySummaryCard mem={mem} onOpenMemory={onOpenMemory} />}
        <div className="card">
          <div className="card-title">Why instant browse?</div>
          <div className="muted small">Opening a drive here reads only the current folder in &lt;5 ms. Pick a subfolder (like your user folder or a project) and click <b>▶ Scan</b> to build a fast, cached 3D City without waiting for the whole disk.</div>
        </div>
      </aside>
    </main>
  );
}

function SystemOverview({
  volumes, home, mem, mode, chooseMode, city, folderView, scanning, hasLastScan, onOpenPath, onScan, onOpenDrive, onReveal, onOpenMemory, onReturnToScan, cachedAt, recs, onRecAction,
}: {
  volumes: Volume[];
  home: string | null;
  mem: MemorySample | null;
  mode: ViewMode;
  chooseMode: (m: ViewMode) => void;
  city: CityData;
  folderView: FolderView;
  scanning: boolean;
  hasLastScan: boolean;
  onOpenPath: (p: string) => void;
  onScan: (p: string, force?: boolean) => void;
  onOpenDrive: (id: number) => void;
  onReveal: (path: string) => void;
  onOpenMemory: () => void;
  onReturnToScan: () => void;
  cachedAt: (mount: string) => number | null;
  recs: Recommendation[];
  onRecAction: (a: RecAction) => void;
}) {
  const totalCap = volumes.reduce((s, v) => s + v.total, 0);
  const totalFree = volumes.reduce((s, v) => s + v.free, 0);
  const totalUsed = Math.max(0, totalCap - totalFree);
  return (
    <main className="layout">
      <section className="left">
        <nav className="trail"><b>This PC (All Drives)</b></nav>
        <div className="folder-head">
          <div className="folder-size">{formatBytes(totalUsed)}</div>
          <div className="muted">{formatBytes(totalFree)} free of {formatBytes(totalCap)} across {volumes.length} {volumes.length === 1 ? "drive" : "drives"}</div>
          <div className="muted small">Click any drive to scan its folders in detail.</div>
        </div>
        <ul className="folder-list">
          {volumes.map(v => {
            const used = Math.max(0, v.total - v.free);
            const low = v.free / (v.total || 1) < 0.05;
            const ts = cachedAt(v.mount);
            return (
              <li key={v.mount} onClick={() => !scanning && onOpenPath(v.mount)} onContextMenu={e => { e.preventDefault(); onReveal(v.mount); }} title={ts ? `Cached snapshot (${ago(ts) || "recent"}) — click to open 3D City instantly` : `Click to browse ${v.mount} instantly on-demand · Right-click to reveal`}>
                <div className="row">
                  <span className="name">💾 {v.mount.replace(/\\$/, "")}{v.name ? ` · ${v.name}` : ""}{ts ? " ⚡" : ""}</span>
                  <span className="size">{formatBytes(used)}</span>
                </div>
                <div className="bar"><div style={{ width: percent(used, v.total || 1).replace("<0.1%", "0%"), background: low ? "#EF4444" : undefined }} /></div>
                <div className="muted small">{formatBytes(v.free)} free of {formatBytes(v.total)} ({percent(used, v.total || 1)} used){ts ? ` · cached ${ago(ts) || "now"}` : " · instant browse"}</div>
              </li>
            );
          })}
          {home && (
            <li onClick={() => !scanning && onOpenPath(home)} title={`Browse or open your personal user folder (${home})`}>
              <div className="row"><span className="name">🏠 My home folder{cachedAt(home) ? " ⚡" : ""}</span><span className="size">Quick</span></div>
              <div className="muted small mono">{home}</div>
            </li>
          )}
        </ul>
      </section>

      <section className="center">
        <div className="center-bar">
          <span className="center-label">
            This PC · Whole-computer map
            <Tip text="Live overview of all drives on your computer. Click any drive building (like C: or F:) to scan it and explore every folder inside in 3D City or 2D Map." />
          </span>
          <div className="mode-switch" role="tablist" aria-label="Disk visualization style">
            <button role="tab" aria-selected={mode === "city"} className={mode === "city" ? "on" : ""} onClick={() => chooseMode("city")} title="3D City: each drive is a district (taller = bigger)">🏙 3D City</button>
            <button role="tab" aria-selected={mode === "classic"} className={mode === "classic" ? "on" : ""} onClick={() => chooseMode("classic")} title="2D Map: flat treemap where each rectangle's area matches its size">▦ 2D Map</button>
          </div>
        </div>
        {volumes.length === 0 ? (
          <div className="city loading">Reading drives…</div>
        ) : mode === "city" ? (
          <CityView data={city} onOpen={onOpenDrive} onReveal={onReveal} onUp={null} />
        ) : (
          <>
            <Treemap view={folderView} onOpen={onOpenDrive} onReveal={onReveal} />
            <Legend />
          </>
        )}
      </section>

      <aside className="right">
        <RecommendationsCard items={recs} onAction={onRecAction} />
        {mem && <MemorySummaryCard mem={mem} onOpenMemory={onOpenMemory} />}

        <div className="card">
          <div className="card-title">Whole computer storage</div>
          <div className="big">{formatBytes(totalUsed)}</div>
          <div className="muted">{formatBytes(totalFree)} free of {formatBytes(totalCap)} ({percent(totalUsed, totalCap || 1)} used)</div>
          <div className="bar big" style={{ marginTop: 8 }}><div style={{ width: percent(totalUsed, totalCap || 1).replace("<0.1%", "0%") }} /></div>
          {hasLastScan && (
            <button className="primary" style={{ marginTop: 10, width: "100%" }} onClick={onReturnToScan}>
              Return to last folder scan ›
            </button>
          )}
        </div>

        <div className="card">
          <div className="card-title">Drill into a drive</div>
          <div className="muted small" style={{ marginBottom: 8 }}>Click a drive in the 3D City / 2D Map or below to inspect every folder, biggest files, and age breakdown.</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {volumes.map(v => {
              const ts = cachedAt(v.mount);
              return (
                <button key={v.mount} disabled={scanning} onClick={() => onScan(v.mount)}>
                  {ts ? "⚡ Open" : "▶ Scan"} {v.mount.replace(/\\$/, "")} {v.name ? `(${v.name})` : ""}
                </button>
              );
            })}
            {home && <button disabled={scanning} onClick={() => onScan(home)}>{cachedAt(home) ? "⚡ Open" : "▶ Scan"} my home folder</button>}
          </div>
        </div>
      </aside>
    </main>
  );
}

function Trail({ view, onOpen, onSystem }: { view: FolderView; onOpen: (id: number) => void; onSystem: () => void }) {
  return (
    <nav className="trail">
      <span><button className="link" onClick={onSystem} title="Back to all drives on This PC">This PC</button><span className="sep">›</span></span>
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
