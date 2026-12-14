// City view layout: the open folder as a city seen from above at an angle
// (isometric). Child folders are districts, their contents are buildings:
// footprint area ∝ size (squarified, like the treemap), height grows with size,
// floors make size countable, scaffolding marks folders changed in the last week,
// and data untouched for a year looks weathered. Pure: no DOM, easy to test.

import { squarify, type Rect } from "./treemap.ts";

export interface CityBuildingData { id: number | null; name: string; size: number; kind: "folder" | "file" | "rest" | string; newest: number }
export interface CityFolder { id: number; name: string; path: string; size: number; newest: number }
export interface CityData {
  folder: CityFolder;
  trail: CityFolder[];
  districts: { folder: CityFolder; buildings: CityBuildingData[] }[];
  loose: CityBuildingData[];
}

export const WORLD = 1000;        // ground is WORLD × WORLD units
export const MAX_HEIGHT = 260;    // tallest building
export const MIN_HEIGHT = 6;
export const FLOOR = 9;           // units per floor
export const CONSTRUCTION_DAYS = 7;
export const WEATHERED_DAYS = 365;

export interface Lot extends Rect { name: string; folderId: number | null; index: number; size: number }
export interface Block extends Rect {
  name: string;
  size: number;
  kind: string;
  /** Folder to open on click (the building's own folder, else its district's). */
  openId: number | null;
  district: number;
  height: number;
  floors: number;
  construction: boolean;
  weathered: boolean;
}
export interface CityLayout { lots: Lot[]; blocks: Block[]; level: number }

function inset(r: Rect, by: number): Rect {
  const d = Math.min(by, r.w / 3, r.h / 3);
  return { x: r.x + d, y: r.y + d, w: Math.max(0, r.w - 2 * d), h: Math.max(0, r.h - 2 * d) };
}

export function heightFor(size: number, maxSize: number): number {
  if (maxSize <= 0 || size <= 0) return MIN_HEIGHT;
  return Math.max(MIN_HEIGHT, MAX_HEIGHT * Math.sqrt(size / maxSize));
}

export function ageDays(newest: number, now: number): number {
  return newest ? (now - newest) / 86400 : Infinity;
}

/** Lays the city out on the WORLD × WORLD ground. `now` is seconds since 1970. */
export function layoutCity(data: CityData, now: number): CityLayout {
  const groups = [
    ...data.districts.map(d => ({ name: d.folder.name, folderId: d.folder.id as number | null, size: d.folder.size, buildings: d.buildings })),
    ...(data.loose.length ? [{ name: "Files here", folderId: null, size: data.loose.reduce((a, b) => a + b.size, 0), buildings: data.loose }] : []),
  ].filter(g => g.size > 0);
  const lotRects = squarify(groups.map(g => g.size), { x: 0, y: 0, w: WORLD, h: WORLD });
  const maxSize = Math.max(0, ...groups.flatMap(g => g.buildings.map(b => b.size)));
  const lots: Lot[] = [];
  const blocks: Block[] = [];
  groups.forEach((g, index) => {
    const lot = lotRects[index];
    if (!lot || lot.w <= 0 || lot.h <= 0) return;
    const street = Math.max(3, Math.min(lot.w, lot.h) * 0.06);
    const ground = inset(lot, street);
    lots.push({ ...ground, name: g.name, folderId: g.folderId, index, size: g.size });
    const plot = inset(ground, Math.min(ground.w, ground.h) * 0.04);
    const rects = squarify(g.buildings.map(b => b.size), plot);
    g.buildings.forEach((b, i) => {
      const r = rects[i];
      if (!r || r.w <= 0 || r.h <= 0) return;
      const foot = inset(r, Math.min(r.w, r.h) * 0.12);
      const height = heightFor(b.size, maxSize);
      const days = ageDays(b.newest, now);
      blocks.push({
        ...foot,
        name: b.name,
        size: b.size,
        kind: b.kind,
        openId: b.kind === "folder" && b.id != null ? b.id : g.folderId,
        district: index,
        height,
        floors: Math.max(1, Math.round(height / FLOOR)),
        construction: b.kind !== "rest" && days <= CONSTRUCTION_DAYS,
        weathered: days >= WEATHERED_DAYS,
      });
    });
  });
  return { lots, blocks: depthSorted(blocks), level: data.trail.length + 1 };
}

/**
 * Painter's order for an isometric view looking from the +x/+y corner: blocks further
 * back (smaller x + y of their centre) are drawn first so nearer ones cover them.
 */
export function depthSorted<T extends Rect>(items: T[]): T[] {
  return [...items].sort((a, b) => (a.x + a.w / 2 + a.y + a.h / 2) - (b.x + b.w / 2 + b.y + b.h / 2));
}

const COS = Math.cos(Math.PI / 6);
const SIN = Math.sin(Math.PI / 6);

/** World (x, y on the ground, z up) to screen, before camera pan and zoom. */
export function iso(x: number, y: number, z = 0): { x: number; y: number } {
  return { x: (x - y) * COS, y: (x + y) * SIN - z };
}

/** Screen outline of a box: the six corners of its silhouette, clockwise. */
export function silhouette(b: Rect & { height: number }): { x: number; y: number }[] {
  const { x, y, w, h, height: z } = b;
  return [iso(x, y, z), iso(x + w, y, z), iso(x + w, y + h, z), iso(x + w, y + h, 0), iso(x, y + h, 0), iso(x, y + h, z)];
}

export function pointInPolygon(p: { x: number; y: number }, poly: { x: number; y: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** The front-most block under a point in world-screen coordinates (before pan/zoom), if any. */
export function hitTest(blocks: Block[], p: { x: number; y: number }): Block | null {
  for (let i = blocks.length - 1; i >= 0; i--) if (pointInPolygon(p, silhouette(blocks[i]))) return blocks[i];
  return null;
}

/** The lot (district ground) under a point, for clicks on streets and plazas. */
export function lotAt(lots: Lot[], p: { x: number; y: number }): Lot | null {
  for (const l of lots) {
    const poly = [iso(l.x, l.y), iso(l.x + l.w, l.y), iso(l.x + l.w, l.y + l.h), iso(l.x, l.y + l.h)];
    if (pointInPolygon(p, poly)) return l;
  }
  return null;
}

/** Screen bounds of the whole ground, to fit the camera. */
export function groundBounds(): { minX: number; minY: number; maxX: number; maxY: number } {
  const c = [iso(0, 0, MAX_HEIGHT), iso(WORLD, 0), iso(WORLD, WORLD), iso(0, WORLD)];
  return { minX: Math.min(...c.map(p => p.x)), minY: Math.min(...c.map(p => p.y)), maxX: Math.max(...c.map(p => p.x)), maxY: Math.max(...c.map(p => p.y)) };
}

/** A colour mixed toward grey by `amount` (0..1): weathering. */
export function weather(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const grey = (r + g + b) / 3;
  const mix = (c: number) => Math.round(c + (grey - c) * amount);
  return `#${[mix(r), mix(g), mix(b)].map(c => c.toString(16).padStart(2, "0")).join("")}`;
}

/** A colour scaled lighter (>1) or darker (<1): building face shading. */
export function shade(hex: string, factor: number): string {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => Math.max(0, Math.min(255, Math.round(v * factor))));
  return `#${c.map(v => v.toString(16).padStart(2, "0")).join("")}`;
}

export interface DriveInfo { mount: string; name: string; total: number; free: number }

/**
 * Instant whole-computer City view built directly from mounted drives (0 ms, no
 * disk crawl). Each drive is a district with Used space and Free space buildings;
 * clicking any drive's id (1..N) triggers a detailed scan of that drive.
 */
export function buildSystemCity(volumes: DriveInfo[]): { city: CityData; mountById: Record<number, string> } {
  const total = volumes.reduce((s, v) => s + v.total, 0);
  const mountById: Record<number, string> = {};
  const districts = volumes.map((v, i) => {
    const id = i + 1;
    mountById[id] = v.mount;
    const label = v.mount.replace(/\\$/, "");
    const title = v.name ? `${label} · ${v.name}` : label;
    const used = Math.max(0, v.total - v.free);
    const buildings: CityBuildingData[] = [];
    if (used > 0) buildings.push({ id, name: `${label} Used`, size: used, kind: "folder", newest: 0 });
    if (v.free > 0) buildings.push({ id, name: `${label} Free`, size: v.free, kind: "rest", newest: 0 });
    return {
      folder: { id, name: title, path: v.mount, size: v.total, newest: 0 },
      buildings,
    };
  });
  return {
    city: {
      folder: { id: 0, name: "This PC (All Drives)", path: "This PC", size: total, newest: 0 },
      trail: [],
      districts,
      loose: [],
    },
    mountById,
  };
}
