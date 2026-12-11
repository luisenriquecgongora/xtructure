// TreemapView: the treemap of one folder: child folders (blue) and big files (coloured by type),
// plus one block for the folder's small files. Click a folder block to open it.
import { useEffect, useMemo, useRef, useState } from "react";
import type { FolderView } from "./api";
import { capItems, squarify } from "./treemap";
import { FAMILY_COLORS, familyOf, formatBytes, percent } from "./format";

type Block =
  | { kind: "folder"; id: number; name: string; size: number; path: string }
  | { kind: "file"; name: string; size: number; path: string }
  | { kind: "small"; name: string; size: number; count: number }
  | { kind: "others"; name: string; size: number; count: number };

const MAX_BLOCKS = 80;

export function blocksOf(view: FolderView): Block[] {
  const sep = view.folder.path.includes("\\") ? "\\" : "/";
  const base = view.folder.path.replace(/[\\/]+$/, "");
  const items: Block[] = [
    ...view.folders.filter(f => f.size > 0).map(f => ({ kind: "folder" as const, id: f.id, name: f.name, size: f.size, path: f.path })),
    ...view.files.map(f => ({ kind: "file" as const, name: f.name, size: f.size, path: `${base}${sep}${f.name}` })),
  ];
  if (view.smallBytes > 0) items.push({ kind: "small", name: `${view.smallFiles} smaller files`, size: view.smallBytes, count: view.smallFiles });
  return capItems<Block>(items, MAX_BLOCKS, (size, count) => ({ kind: "others", name: `${count} more items`, size, count }));
}

// Neighbouring folders get different shades of blue so their borders read at a glance.
const FOLDER_SHADES = ["#2F5DA9", "#4A78C2", "#24508F", "#3B6CB8", "#1F4A85", "#5585CC"];

function colorOf(b: Block, i: number): string {
  if (b.kind === "folder") return FOLDER_SHADES[i % FOLDER_SHADES.length];
  if (b.kind === "file") return FAMILY_COLORS[familyOf(b.name)];
  return FAMILY_COLORS[b.kind];
}

export function Treemap({ view, onOpen, onReveal }: { view: FolderView; onOpen: (id: number) => void; onReveal: (path: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const blocks = useMemo(() => blocksOf(view), [view]);
  const rects = useMemo(() => squarify(blocks.map(b => b.size), { x: 0, y: 0, w: size.w, h: size.h }), [blocks, size]);
  const total = view.folder.size || 1;

  return (
    <div className="treemap" ref={host}>
      {blocks.map((b, i) => {
        const r = rects[i];
        if (!r || r.w < 1 || r.h < 1) return null;
        const label = r.w > 56 && r.h > 22;
        const title = `${b.name}\n${formatBytes(b.size)} · ${percent(b.size, total)} of this folder${b.kind === "folder" ? "\nClick to open · right-click to show in Explorer" : b.kind === "file" ? "\nRight-click to show in Explorer" : ""}`;
        return (
          <div
            key={`${b.kind}-${b.name}-${i}`}
            className={`tm-block ${b.kind}`}
            style={{ left: r.x, top: r.y, width: r.w, height: r.h, background: colorOf(b, i) }}
            title={title}
            onClick={() => { if (b.kind === "folder") onOpen(b.id); }}
            onContextMenu={e => { e.preventDefault(); if (b.kind === "folder" || b.kind === "file") onReveal(b.path); }}
          >
            {label && (
              <span className="tm-label">
                <span className="tm-name">{b.name}</span>
                {r.h > 36 && <span className="tm-size">{formatBytes(b.size)}</span>}
              </span>
            )}
          </div>
        );
      })}
      {view.folder.size === 0 && <div className="tm-empty">This folder is empty.</div>}
    </div>
  );
}
