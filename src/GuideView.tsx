// In-app offline Field Guide / Wiki explaining every visual, metric, and safety guarantee.
import { useMemo, useState } from "react";
import { filterGuideSections, GUIDE_SECTIONS, type GuideTopicId, SHORTCUTS } from "./guide";

export function GuideView({
  onClose,
  onNavigate,
}: {
  onClose: () => void;
  onNavigate: (target: "storage" | "memory" | "cleanup") => void;
}) {
  const [topic, setTopic] = useState<GuideTopicId | "all">("all");
  const [query, setQuery] = useState("");
  const sections = useMemo(() => filterGuideSections(query, topic), [query, topic]);
  const showShortcuts = (topic === "all" || topic === "shortcuts") &&
    (!query.trim() || SHORTCUTS.some(r => `${r.keys} ${r.where} ${r.action}`.toLowerCase().includes(query.trim().toLowerCase())));

  return (
    <main className="guide-layout">
      <aside className="guide-nav">
        <div className="guide-nav-head">
          <h3>📖 Field Guide</h3>
          <div className="muted small">Offline wiki · press F1 anytime</div>
        </div>
        <input
          className="guide-search"
          type="search"
          placeholder="Search pistons, cranes, AppBar…"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
        <nav className="guide-topics" aria-label="Guide topics">
          <button className={topic === "all" ? "on" : ""} onClick={() => setTopic("all")}>✨ All topics</button>
          {GUIDE_SECTIONS.map(sec => (
            <button key={sec.id} className={topic === sec.id ? "on" : ""} onClick={() => setTopic(sec.id)}>
              {sec.icon} {sec.title.replace(/\s*\(.*\)$/, "")}
            </button>
          ))}
        </nav>
        <div className="guide-nav-foot muted small">
          Also published on GitHub under <b>docs/GUIDE.md</b> and the repository Wiki.
        </div>
      </aside>

      <section className="guide-body">
        <div className="cleanup-head">
          <div>
            <h2>XTRUCTURE Field Guide &amp; Wiki</h2>
            <div className="muted">What every visual metaphor, color, piston, building, and recommendation represents.</div>
          </div>
          <button onClick={onClose}>✕ Close</button>
        </div>

        {sections.length === 0 && !showShortcuts ? (
          <div className="panel-card muted">No guide entries match "{query}". Try searching for "piston", "crane", "VRAM", "AppBar", or "Recycle Bin".</div>
        ) : (
          <div className="guide-sections">
            {sections.map(sec => (
              <section key={sec.id} className="panel-card guide-section">
                <div className="guide-sec-head">
                  <div>
                    <h3>{sec.icon} {sec.title}</h3>
                    <div className="muted small">{sec.tagline}</div>
                  </div>
                  {sec.action && (
                    <button className="primary" onClick={() => onNavigate(sec.action!.target)}>
                      {sec.action.label} ›
                    </button>
                  )}
                </div>

                <div className="guide-entries">
                  {sec.entries.map(entry => (
                    <article key={entry.title} className="guide-entry">
                      <h4>{entry.title}</h4>
                      <p>{entry.summary}</p>
                      {entry.legends && (
                        <div className="guide-legends">
                          {entry.legends.map(leg => (
                            <div key={leg.label} className="guide-legend">
                              <span className="guide-swatch" style={{ background: leg.color }} />
                              <div>
                                <b>{leg.label}</b>
                                <span className="muted"> — {leg.meaning}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      {entry.bullets && (
                        <ul className="guide-bullets">
                          {entry.bullets.map(b => <li key={b}>{b}</li>)}
                        </ul>
                      )}
                      {entry.tip && <div className="guide-tip">💡 {entry.tip}</div>}
                    </article>
                  ))}
                </div>

                {sec.id === "shortcuts" && showShortcuts && (
                  <div className="guide-shortcuts">
                    <h4>Controls &amp; keyboard shortcuts</h4>
                    <table className="prog">
                      <thead><tr><th>Control</th><th>Where</th><th>What it does</th></tr></thead>
                      <tbody>
                        {SHORTCUTS.map(row => (
                          <tr key={`${row.keys}-${row.where}`}>
                            <td><kbd className="guide-kbd">{row.keys}</kbd></td>
                            <td className="muted">{row.where}</td>
                            <td>{row.action}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
