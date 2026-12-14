// Cleanup advisor screen. Lists safe-to-remove space (caches, temp, build output),
// nothing ticked by default. "Move to Recycle Bin" opens a confirm step listing
// every item; only after that are exactly those paths sent to the Recycle Bin.
import { useEffect, useState } from "react";
import { type Advisory, api } from "./api";
import { type Candidate, type CleanResult, grouped, pathsToMove, pickStale, selectionTotal, toggle } from "./cleanup";
import { ago, formatBytes } from "./format";
import { Tip } from "./Tip";

export function CleanupView({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<Candidate[] | null>(null);
  const [advisories, setAdvisories] = useState<Advisory[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState<CleanResult | null>(null);

  const load = () => {
    setItems(null);
    setError("");
    api.findCleanup().then(setItems).catch(e => setError(String(e?.message || e)));
    api.findAdvisories().then(setAdvisories).catch(() => {});
  };
  useEffect(load, []);

  function copyCmd(id: string, cmd: string) {
    navigator.clipboard?.writeText(cmd).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId(c => (c === id ? null : c)), 2000);
    }).catch(() => {});
  }

  const total = items ? selectionTotal(items, picked) : { count: 0, size: 0 };
  const chosen = items?.filter(c => picked.has(c.id)) ?? [];

  async function move() {
    if (!items) return;
    setWorking(true);
    try {
      const r = await api.clean(pathsToMove(items, picked));
      setResult(r);
      setPicked(new Set());
      setConfirming(false);
      load();
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally {
      setWorking(false);
    }
  }

  return (
    <main className="cleanup">
      <div className="cleanup-head">
        <div>
          <h2>🧹 Clean up</h2>
          <div className="muted">Files that apps make again or download again when they need them, so removing them is safe. Nothing is selected for you. Selected items go to the Recycle Bin, so you can restore them.</div>
        </div>
        <div className="cleanup-actions">
          <button onClick={load} disabled={!items || working}>↻ Look again</button>
          <button onClick={onClose}>✕ Close</button>
        </div>
      </div>

      {error && <div className="error-bar">{error}</div>}
      {result && (
        <div className="cleanup-result">
          Moved {result.moved.length} item{result.moved.length === 1 ? "" : "s"} to the Recycle Bin ({formatBytes(result.freed)}). <b>Empty the Recycle Bin to get the space back.</b>
          {result.failed.length > 0 && (
            <ul>{result.failed.map(([p, why]) => <li key={p}><span className="mono">{p}</span>: {why}</li>)}</ul>
          )}
        </div>
      )}

      {!items && !error && <div className="muted cleanup-loading">Looking for safe space… (measuring caches takes a few seconds)</div>}
      {items && items.length === 0 && advisories.length === 0 && <div className="muted cleanup-loading">Nothing to clean. Scan a folder with projects to find build output too.</div>}

      {items && (items.length > 0 || advisories.length > 0) && (
        <div className="cleanup-list">
          {items.length > 0 && (
            <div className="cleanup-quick">
              <button onClick={() => setPicked(pickStale(items, picked))} title="Selects project build folders not used for 30 days, skipping any with a warning">Select unused (30+ days)</button>
              <button onClick={() => setPicked(new Set())} disabled={!picked.size}>Clear selection</button>
            </div>
          )}
          {grouped(items).map(g => (
            <section key={g.key} className="cleanup-group">
              <h3>{g.title} <span className="muted">· {formatBytes(g.size)}</span> <Tip text={g.tip} /></h3>
              <div className="muted small">{g.blurb}</div>
              {g.items.map(c => (
                <label key={c.id} className={`cleanup-item${picked.has(c.id) ? " on" : ""}`}>
                  <input type="checkbox" checked={picked.has(c.id)} onChange={() => setPicked(p => toggle(p, c.id))} />
                  <div className="ci-body">
                    <div className="ci-top">
                      <b>{c.label}</b>
                      {c.stale && <span className="tag">not used for 30+ days</span>}
                      <span className="ci-size">{formatBytes(c.size)}</span>
                    </div>
                    <div className="mono small ci-path" title={c.paths.join("\n")}>{c.paths.length === 1 ? c.paths[0] : `${c.paths.length} items in ${c.id}`}</div>
                    <div className="small">{c.why} {c.newest ? <span className="muted">Last change {ago(c.newest)}.</span> : null}</div>
                    <div className="small muted">If you need it again: {c.comesBack}</div>
                    {c.warning && <div className="ci-warn small">⚠ {c.warning}</div>}
                  </div>
                  <button className="ghost" onClick={e => { e.preventDefault(); api.reveal(c.paths.length === 1 ? c.paths[0] : c.id).catch(() => {}); }} title="Show in Explorer">↗</button>
                </label>
              ))}
            </section>
          ))}

          {advisories.length > 0 && (
            <section className="cleanup-group">
              <h3>🛠 Guided optimizations (virtual disks &amp; system) <Tip text="Virtual disks (WSL2 / Docker .vhdx) and Windows system stores (WinSxS) cannot be sent to the Recycle Bin. Copy the official Windows command below and run it in an Administrator terminal to reclaim space safely." /></h3>
              <div className="muted small">Read-only guidance — XTRUCTURE never modifies virtual disks or Windows system files automatically.</div>
              {advisories.map(a => (
                <div key={a.id} className="cleanup-item advisory">
                  <div className="ci-body">
                    <div className="ci-top">
                      <b>{a.title}</b>
                      <span className="tag">guided</span>
                      <span className="ci-size">{formatBytes(a.size)}</span>
                    </div>
                    <div className="mono small ci-path" title={a.path}>{a.path}</div>
                    <div className="small">{a.why}</div>
                    <div className="adv-cmd">
                      <code className="mono">{a.command}</code>
                      <button onClick={() => copyCmd(a.id, a.command)}>{copiedId === a.id ? "✓ Copied" : "📋 Copy"}</button>
                    </div>
                  </div>
                  <button className="ghost" onClick={() => api.reveal(a.path).catch(() => {})} title="Show in Explorer">↗</button>
                </div>
              ))}
            </section>
          )}
        </div>
      )}

      <div className="cleanup-foot">
        <span>{total.count ? <><b>{total.count}</b> selected · <b>{formatBytes(total.size)}</b></> : <span className="muted">Select what you want to remove.</span>}</span>
        <button className="primary" disabled={!total.count || working} onClick={() => setConfirming(true)}>Move to Recycle Bin…</button>
      </div>

      {confirming && (
        <div className="modal-back" onClick={() => !working && setConfirming(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <h3>Move {total.count} item{total.count === 1 ? "" : "s"} ({formatBytes(total.size)}) to the Recycle Bin?</h3>
            <ul className="confirm-list">
              {chosen.map(c => (
                <li key={c.id}><b>{c.label}</b> · {formatBytes(c.size)}<div className="mono small">{c.paths.length === 1 ? c.paths[0] : `${c.paths.length} items in ${c.id}`}</div>{c.warning && <div className="ci-warn small">⚠ {c.warning}</div>}</li>
              ))}
            </ul>
            <div className="small muted">You can restore them from the Recycle Bin. The space is freed when you empty the Recycle Bin. Items Windows cannot recycle are skipped, never deleted.</div>
            <div className="modal-actions">
              <button onClick={() => setConfirming(false)} disabled={working}>Cancel</button>
              <button className="primary" onClick={move} disabled={working}>{working ? "Moving…" : "Move to Recycle Bin"}</button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
