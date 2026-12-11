// Cleanup advisor screen. Lists safe-to-remove space (caches, temp, build output),
// nothing ticked by default. "Move to Recycle Bin" opens a confirm step listing
// every item; only after that are exactly those paths sent to the Recycle Bin.
import { useEffect, useState } from "react";
import { api } from "./api";
import { type Candidate, type CleanResult, grouped, pathsToMove, pickStale, selectionTotal, toggle } from "./cleanup";
import { ago, formatBytes } from "./format";

export function CleanupView({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<Candidate[] | null>(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState<CleanResult | null>(null);

  const load = () => {
    setItems(null);
    setError("");
    api.findCleanup().then(setItems).catch(e => setError(String(e?.message || e)));
  };
  useEffect(load, []);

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
          <div className="muted">Space that comes back on its own. Nothing is ticked for you, and ticked items go to the Recycle Bin, not deleted.</div>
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
      {items && items.length === 0 && <div className="muted cleanup-loading">Nothing to clean. Scan a folder with projects to find build output too.</div>}

      {items && items.length > 0 && (
        <div className="cleanup-list">
          <div className="cleanup-quick">
            <button onClick={() => setPicked(pickStale(items, picked))} title="Ticks build output not touched for 30 days that has no warning">Tick unused for 30+ days</button>
            <button onClick={() => setPicked(new Set())} disabled={!picked.size}>Untick all</button>
          </div>
          {grouped(items).map(g => (
            <section key={g.key} className="cleanup-group">
              <h3>{g.title} <span className="muted">· {formatBytes(g.size)}</span></h3>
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
                    <div className="small muted">Comes back: {c.comesBack}</div>
                    {c.warning && <div className="ci-warn small">⚠ {c.warning}</div>}
                  </div>
                  <button className="ghost" onClick={e => { e.preventDefault(); api.reveal(c.paths.length === 1 ? c.paths[0] : c.id).catch(() => {}); }} title="Show in Explorer">↗</button>
                </label>
              ))}
            </section>
          ))}
        </div>
      )}

      <div className="cleanup-foot">
        <span>{total.count ? <><b>{total.count}</b> ticked · <b>{formatBytes(total.size)}</b></> : <span className="muted">Tick what you want to remove.</span>}</span>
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
            <div className="small muted">You can restore them from the Recycle Bin. The space comes back when you empty it. Items Windows cannot recycle are skipped, never deleted.</div>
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
