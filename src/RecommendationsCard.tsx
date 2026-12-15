// Reusable right-sidebar card displaying live optimization recommendations
// with 1-click actions (never auto-deletes or auto-kills).
import type { RecAction, Recommendation, Severity } from "./recommendations";
import { Tip } from "./Tip";

const BADGE_LABEL: Record<Severity, string> = {
  high: "Action",
  medium: "Optimize",
  tip: "Tip",
};

export function RecommendationsCard({
  items,
  onAction,
  busyModel,
}: {
  items: Recommendation[];
  onAction: (action: RecAction) => void;
  busyModel?: string | null;
}) {
  return (
    <div className="card rec-card">
      <div className="card-title row">
        <span>
          ✨ Recommendations
          <Tip align="left" text="Live optimization tips calculated locally from your current RAM, GPU, and drive usage. Nothing is deleted or closed unless you click an action." />
        </span>
      </div>
      <ul className="rec-list">
        {items.map(r => {
          const disabled = r.action?.kind === "unload" && busyModel === r.action.model;
          return (
            <li key={r.id} className={`rec-item rec-${r.severity}`}>
              <div className="rec-head">
                <span className={`rec-badge rec-sev-${r.severity}`}>{BADGE_LABEL[r.severity]}</span>
                <b>{r.title}</b>
              </div>
              <div className="rec-detail">{r.detail}</div>
              {r.action && (
                <button
                  className="rec-act"
                  disabled={disabled}
                  onClick={() => onAction(r.action!)}
                >
                  {disabled ? "Working…" : r.action.label}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
