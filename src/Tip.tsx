// A small "?" badge that explains a concept on hover or keyboard focus.
// align="left" opens the bubble towards the left, for badges near the right edge.
export function Tip({ text, align }: { text: string; align?: "left" }) {
  return (
    <span className={`tip${align === "left" ? " left" : ""}`} tabIndex={0} role="note" aria-label={text} data-tip={text}>?</span>
  );
}
