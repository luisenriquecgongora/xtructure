// A small "?" badge that explains a concept on hover or keyboard focus.
// The bubble is a real element hidden with display:none until then, so nothing of it
// is drawn while it is closed. align="left" opens it towards the left, for badges
// near the right edge.
export function Tip({ text, align }: { text: string; align?: "left" }) {
  return (
    <span className={`tip${align === "left" ? " tip-left" : ""}`} tabIndex={0} role="note" aria-label={text}>
      ?<span className="tip-bubble" aria-hidden="true">{text}</span>
    </span>
  );
}
