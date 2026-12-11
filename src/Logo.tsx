// The tower crane from the app icon (src-tauri/icons/icon.svg), drawn without its tile.
export function CraneLogo({ size = 28 }: { size?: number }) {
  return (
    <svg className="crane-logo" width={size} height={size} viewBox="140 130 700 780" aria-hidden="true">
      <g stroke="#F5A524" strokeLinejoin="round" strokeLinecap="round" fill="none">
        <path d="M330 150 L850 300 M330 150 L170 300" strokeWidth="18" />
        <path d="M290 300 L330 150 L370 300" strokeWidth="30" />
        <rect x="160" y="300" width="710" height="62" strokeWidth="30" />
        <path d="M370 362 L410 300 L450 362 L490 300 L530 362 L570 300 L610 362 L650 300 L690 362 L730 300 L770 362 L810 300 L850 362" strokeWidth="18" />
        <rect x="290" y="362" width="80" height="508" strokeWidth="30" />
        <path d="M290 362 L370 440 L290 520 L370 600 L290 680 L370 760 L290 840" strokeWidth="18" />
        <path d="M720 362 L720 572" strokeWidth="16" />
      </g>
      <g fill="#F5A524">
        <rect x="172" y="362" width="96" height="84" rx="8" />
        <rect x="370" y="362" width="62" height="56" rx="8" />
        <rect x="690" y="356" width="60" height="26" rx="6" />
        <rect x="230" y="860" width="200" height="34" rx="10" />
        <rect x="696" y="566" width="48" height="34" rx="8" />
      </g>
      <rect x="620" y="620" width="200" height="120" rx="10" fill="#C2410C" />
    </svg>
  );
}
