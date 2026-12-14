// City view: the open folder drawn as an isometric city on a canvas (layout in
// city.ts). Drag to move, wheel to zoom, single-click to inspect a building or
// district, double-click a folder to enter inside, Backspace or Up to go back.
import { useEffect, useMemo, useRef, useState } from "react";
import { FAMILY_COLORS, familyOf, formatBytes, percent } from "./format";
import { Tip } from "./Tip";
import { Block, CityData, FLOOR, groundBounds, hitTest, iso, layoutCity, Lot, lotAt, shade, weather } from "./city";

const DISTRICT_COLORS = ["#3B82F6", "#8B5CF6", "#10B981", "#F59E0B", "#EF4444", "#06B6D4", "#EC4899", "#84CC16", "#F97316", "#6366F1"];

function baseColor(b: Block): string {
  const c = b.kind === "file" ? FAMILY_COLORS[familyOf(b.name)] : b.kind === "rest" ? "#94A3B8" : DISTRICT_COLORS[b.district % DISTRICT_COLORS.length];
  return b.weathered ? weather(c, 0.55) : c;
}

interface Camera { x: number; y: number; zoom: number }

export function CityView({ data, onOpen, onUp, onReveal }: { data: CityData; onOpen: (id: number) => void; onUp: (() => void) | null; onReveal: (path: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [cam, setCam] = useState<Camera>({ x: 0, y: 0, zoom: 1 });
  const [hover, setHover] = useState<{ block: Block | null; lot: string | null; x: number; y: number } | null>(null);
  const [selected, setSelected] = useState<{ block: Block | null; lot: Lot | null } | null>(null);
  const drag = useRef<{ x: number; y: number; cx: number; cy: number; moved: boolean } | null>(null);
  const layout = useMemo(() => layoutCity(data, Date.now() / 1000), [data]);

  useEffect(() => { setSelected(null); }, [data.folder.path]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Fit the whole city on screen whenever a new folder opens or the panel resizes
  // (keyed on path so live progressive scan updates preserve the user's pan & zoom).
  useEffect(() => {
    if (!size.w || !size.h) return;
    const g = groundBounds();
    const zoom = Math.min(size.w / (g.maxX - g.minX), size.h / (g.maxY - g.minY)) * 0.92;
    setCam({ zoom, x: size.w / 2 - ((g.minX + g.maxX) / 2) * zoom, y: size.h / 2 - ((g.minY + g.maxY) / 2) * zoom });
  }, [data.folder.path, size.w, size.h]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Backspace" && onUp && !(e.target instanceof HTMLInputElement)) { e.preventDefault(); onUp(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onUp]);

  const toWorld = (sx: number, sy: number) => ({ x: (sx - cam.x) / cam.zoom, y: (sy - cam.y) / cam.zoom });

  useEffect(() => {
    const c = canvas.current;
    if (!c || !size.w) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(size.w * dpr);
    c.height = Math.round(size.h * dpr);
    const ctx = c.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Night sky.
    const sky = ctx.createLinearGradient(0, 0, 0, size.h);
    sky.addColorStop(0, "#0B1220");
    sky.addColorStop(1, "#1E293B");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, size.w, size.h);
    ctx.save();
    ctx.translate(cam.x, cam.y);
    ctx.scale(cam.zoom, cam.zoom);
    const poly = (pts: { x: number; y: number }[], fill: string, stroke?: string) => {
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1 / cam.zoom; ctx.stroke(); }
    };
    // Ground and streets.
    poly([iso(0, 0), iso(1000, 0), iso(1000, 1000), iso(0, 1000)], "#334155");
    for (const l of layout.lots) {
      const hot = (hover?.lot === l.name && !hover?.block) || (selected?.lot?.name === l.name && !selected?.block);
      const selLot = selected?.lot?.name === l.name && !selected?.block;
      poly([iso(l.x, l.y), iso(l.x + l.w, l.y), iso(l.x + l.w, l.y + l.h), iso(l.x, l.y + l.h)], hot ? "#64748B" : "#475569", selLot ? "#FACC15" : "#1E293B");
    }
    // Buildings, back to front.
    for (const b of layout.blocks) {
      const col = baseColor(b);
      const z = b.height;
      const top = [iso(b.x, b.y, z), iso(b.x + b.w, b.y, z), iso(b.x + b.w, b.y + b.h, z), iso(b.x, b.y + b.h, z)];
      const left = [iso(b.x, b.y + b.h, z), iso(b.x + b.w, b.y + b.h, z), iso(b.x + b.w, b.y + b.h, 0), iso(b.x, b.y + b.h, 0)];
      const right = [iso(b.x + b.w, b.y, z), iso(b.x + b.w, b.y + b.h, z), iso(b.x + b.w, b.y + b.h, 0), iso(b.x + b.w, b.y, 0)];
      const isHover = hover?.block === b;
      const isSel = selected?.block === b;
      poly(left, shade(col, isHover || isSel ? 1.05 : 0.78), isSel ? "#FACC15" : undefined);
      poly(right, shade(col, isHover || isSel ? 0.88 : 0.6), isSel ? "#FACC15" : undefined);
      poly(top, shade(col, isHover || isSel ? 1.35 : 1.15), isSel ? "#FACC15" : "rgba(0,0,0,.25)");
      // Floors: a line every FLOOR units on both visible faces (skipped when too dense to see).
      if (b.floors > 1 && FLOOR * cam.zoom > 2.5) {
        ctx.strokeStyle = "rgba(0,0,0,.22)";
        ctx.lineWidth = 1 / cam.zoom;
        ctx.beginPath();
        for (let f = 1; f < b.floors; f++) {
          const h = (f * z) / b.floors;
          const a = iso(b.x, b.y + b.h, h), m = iso(b.x + b.w, b.y + b.h, h), e = iso(b.x + b.w, b.y, h);
          ctx.moveTo(a.x, a.y); ctx.lineTo(m.x, m.y); ctx.lineTo(e.x, e.y);
        }
        ctx.stroke();
      }
      // Lit windows on big folders at night: a few per floor on the front face.
      if (b.kind === "folder" && !b.weathered && b.w * cam.zoom > 14 && FLOOR * cam.zoom > 4) {
        ctx.fillStyle = "rgba(253, 230, 138, .55)";
        const cols = Math.min(6, Math.floor(b.w / 8));
        for (let f = 0; f < b.floors; f++) for (let k = 0; k < cols; k++) {
          if ((f * 7 + k * 3 + b.name.length) % 5 > 1) continue;
          const wx = b.x + ((k + 0.5) * b.w) / cols, wz = ((f + 0.45) * z) / b.floors;
          const p = iso(wx, b.y + b.h, wz);
          ctx.fillRect(p.x - 1.2, p.y - 1.5, 2.4, 3);
        }
      }
      // Construction: scaffolding stripes on the front face and a crane on the roof.
      if (b.construction) {
        ctx.strokeStyle = "#FACC15";
        ctx.lineWidth = 1.2 / cam.zoom;
        ctx.beginPath();
        for (let t = 0; t <= 4; t++) {
          const p0 = iso(b.x + (t * b.w) / 4, b.y + b.h, 0), p1 = iso(b.x + (t * b.w) / 4, b.y + b.h, z);
          ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y);
        }
        ctx.stroke();
        const base = iso(b.x + b.w * 0.3, b.y + b.h * 0.3, z);
        const mast = Math.max(14, z * 0.25);
        ctx.strokeStyle = "#F59E0B";
        ctx.lineWidth = 2 / cam.zoom;
        ctx.beginPath();
        ctx.moveTo(base.x, base.y); ctx.lineTo(base.x, base.y - mast);
        ctx.lineTo(base.x + mast * 0.9, base.y - mast); ctx.moveTo(base.x, base.y - mast); ctx.lineTo(base.x - mast * 0.3, base.y - mast);
        ctx.stroke();
      }
    }
    // District names on the street corner nearest the viewer.
    ctx.textAlign = "center";
    for (const l of layout.lots) {
      if (l.w * cam.zoom < 40) continue;
      const p = iso(l.x + l.w, l.y + l.h);
      ctx.font = `${600} ${Math.max(9, Math.min(15, l.w * cam.zoom * 0.05)) / cam.zoom}px "Segoe UI", sans-serif`;
      ctx.fillStyle = "rgba(226, 232, 240, .92)";
      ctx.fillText(l.name.length > 24 ? `${l.name.slice(0, 23)}…` : l.name, p.x, p.y + 14 / cam.zoom);
    }
    ctx.restore();
  }, [layout, cam, size, hover, selected]);

  function onMove(e: React.MouseEvent) {
    const r = canvas.current!.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const d = drag.current;
    if (d) {
      if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 6) d.moved = true;
      setCam(c => ({ ...c, x: d.cx + (e.clientX - d.x), y: d.cy + (e.clientY - d.y) }));
      return;
    }
    const w = toWorld(sx, sy);
    const block = hitTest(layout.blocks, w);
    const lot = block ? null : lotAt(layout.lots, w);
    setHover({ block, lot: block ? layout.lots.find(l => l.index === block.district)?.name ?? null : lot?.name ?? null, x: sx, y: sy });
  }

  function pickAt(e: React.MouseEvent): { block: Block | null; lot: Lot | null } {
    const r = canvas.current!.getBoundingClientRect();
    const w = toWorld(e.clientX - r.left, e.clientY - r.top);
    const block = hitTest(layout.blocks, w);
    const lot = block ? layout.lots.find(l => l.index === block.district) ?? null : lotAt(layout.lots, w);
    return { block, lot };
  }

  function revealTarget(block: Block | null, lot: Lot | null): string | null {
    const dist = lot ? data.districts.find(d => d.folder.name === lot.name) : null;
    if (block && block.kind === "file") {
      const raw = dist ? dist.folder.path : data.folder.path;
      const sep = raw.includes("\\") ? "\\" : "/";
      const base = raw.replace(/[\\/]+$/, "");
      return `${base}${sep}${block.name}`;
    }
    return dist?.folder.path ?? (block ? data.folder.path : null);
  }

  function onClick(e: React.MouseEvent) {
    if (drag.current?.moved) return;
    const picked = pickAt(e);
    if (!picked.block && !picked.lot) { setSelected(null); return; }
    setSelected(picked);
  }

  function onDoubleClick(e: React.MouseEvent) {
    const { block, lot } = pickAt(e);
    if (block?.openId != null) return onOpen(block.openId);
    if (lot?.folderId != null) return onOpen(lot.folderId);
    const path = revealTarget(block, lot);
    if (path) onReveal(path);
  }

  function onWheel(e: React.WheelEvent) {
    const r = canvas.current!.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const factor = Math.exp(-e.deltaY * 0.0015);
    setCam(c => {
      const zoom = Math.max(0.05, Math.min(40, c.zoom * factor));
      return { zoom, x: sx - ((sx - c.x) * zoom) / c.zoom, y: sy - ((sy - c.y) * zoom) / c.zoom };
    });
  }

  const hb = hover?.block;
  const total = data.folder.size || 1;
  const building = layout.blocks.length;
  const sites = layout.blocks.filter(b => b.construction).length;
  return (
    <div className="city" ref={host}>
      <canvas
        ref={canvas}
        style={{ width: size.w, height: size.h, cursor: drag.current?.moved ? "grabbing" : hb?.openId != null ? "pointer" : "grab" }}
        onMouseDown={e => { drag.current = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y, moved: false }; }}
        onMouseUp={() => { setTimeout(() => { drag.current = null; }, 0); }}
        onMouseLeave={() => { drag.current = null; setHover(null); }}
        onMouseMove={onMove}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onWheel={onWheel}
        onContextMenu={e => { e.preventDefault(); if (hover?.lot) { const lot = data.districts.find(d => d.folder.name === hover.lot); if (lot) onReveal(lot.folder.path); } }}
      />
      <div className="city-hud">
        <div className="hud-level">LEVEL {layout.level} <Tip text="Your level is how many folders deep you are. Level 1 is the folder you scanned; each folder you open goes one level down." /></div>
        <div className="hud-name">{data.folder.name}</div>
        <div className="hud-stats">{formatBytes(data.folder.size)} · {layout.lots.length} folders · {building} buildings{sites ? ` · 🏗 ${sites} changed this week` : ""} <Tip text="Each block of land is a folder in here. Each building on it is something inside that folder: a subfolder or a big file. Bigger = taller. A crane 🏗 means it changed in the last 7 days; a faded colour means it has not changed for over a year." /></div>
        {onUp && <button className="hud-up" onClick={onUp} title="Go back to the folder that contains this one (Backspace)">▲ Up a level</button>}
      </div>
      {selected && (selected.block || selected.lot) && (() => {
        const sb = selected.block;
        const sl = selected.lot;
        const openId = sb?.openId ?? sl?.folderId ?? null;
        const revPath = revealTarget(sb, sl);
        const title = sb ? sb.name : sl!.name;
        const bytes = sb ? sb.size : sl!.size;
        return (
          <div className="city-inspect">
            <div className="ci-meta">
              <b>{title}</b>
              <span className="muted">
                {formatBytes(bytes)} · {percent(bytes, total)}
                {sb && sl ? ` · in ${sl.name}` : ""}
                {sb?.construction ? " · 🏗 changed this week" : sb?.weathered ? " · >1 yr old" : ""}
              </span>
            </div>
            <div className="ci-btns">
              {openId != null && <button className="primary" onClick={() => onOpen(openId)}>📂 Open folder ›</button>}
              {revPath && <button onClick={() => onReveal(revPath)}>↗ Explorer</button>}
              <button className="ghost" onClick={() => setSelected(null)} title="Dismiss">✕</button>
            </div>
          </div>
        );
      })()}
      <div className="city-help">Drag to pan · scroll to zoom · click to inspect · double-click a folder to enter · Backspace = up a level</div>
      {hover && (hb || hover.lot) && (
        <div className="city-tip" style={{ left: Math.min(hover.x + 14, size.w - 240), top: Math.max(8, hover.y - 10) }}>
          {hb ? (
            <>
              <b>{hb.name}</b>
              <div>{formatBytes(hb.size)} · {percent(hb.size, total)} of {data.folder.name}</div>
              <div className="muted">{hb.floors} floor{hb.floors === 1 ? "" : "s"} · in {hover.lot}</div>
              {hb.construction && <div className="tip-build">🏗 Changed in the last 7 days</div>}
              {hb.weathered && <div className="muted">Not changed for over a year</div>}
              {hb.openId != null && <div className="muted">Click to inspect · double-click to enter</div>}
            </>
          ) : (
            <><b>{hover.lot}</b><div className="muted">Click to inspect · double-click to enter · right-click for Explorer</div></>
          )}
        </div>
      )}
    </div>
  );
}

