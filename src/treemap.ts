// Squarified treemap layout (Bruls, Huizing & van Wijk, 2000): splits a rectangle
// into one block per item, area proportional to its size, keeping blocks as close
// to square as possible so small ones stay readable. Pure: no DOM, easy to test.

export interface Rect { x: number; y: number; w: number; h: number }

/** Worst aspect ratio of a row of areas laid along a side of length `side`. */
function worst(row: number[], side: number): number {
  const sum = row.reduce((a, b) => a + b, 0);
  if (!sum || !side) return Infinity;
  const max = Math.max(...row), min = Math.min(...row);
  const s2 = side * side, sum2 = sum * sum;
  return Math.max((s2 * max) / sum2, sum2 / (s2 * min));
}

/**
 * Lays out `values` (any order; zero and negative values get empty rects) inside `rect`.
 * Returns one rect per value, in the same order as `values`.
 */
export function squarify(values: number[], rect: Rect): Rect[] {
  const out: Rect[] = values.map(() => ({ x: rect.x, y: rect.y, w: 0, h: 0 }));
  const total = values.reduce((a, v) => a + Math.max(0, v), 0);
  if (total <= 0 || rect.w <= 0 || rect.h <= 0) return out;
  const scale = (rect.w * rect.h) / total;
  // Biggest first gives the best squares; remember each item's original index.
  const order = values.map((v, i) => ({ i, a: Math.max(0, v) * scale })).filter(o => o.a > 0).sort((p, q) => q.a - p.a);
  let { x, y, w, h } = rect;
  let k = 0;
  while (k < order.length) {
    const side = Math.min(w, h);
    const row: typeof order = [order[k]];
    let j = k + 1;
    while (j < order.length && worst([...row, order[j]].map(o => o.a), side) <= worst(row.map(o => o.a), side)) {
      row.push(order[j]);
      j++;
    }
    const rowArea = row.reduce((a, o) => a + o.a, 0);
    if (w >= h) {
      // Row is a column on the left.
      const colW = rowArea / h;
      let cy = y;
      for (const o of row) {
        const bh = o.a / colW;
        out[o.i] = { x, y: cy, w: colW, h: bh };
        cy += bh;
      }
      x += colW; w -= colW;
    } else {
      // Row is a strip on top.
      const rowH = rowArea / w;
      let cx = x;
      for (const o of row) {
        const bw = o.a / rowH;
        out[o.i] = { x: cx, y, w: bw, h: rowH };
        cx += bw;
      }
      y += rowH; h -= rowH;
    }
    k = j;
  }
  return out;
}

/**
 * Keeps the `max` biggest items and folds the rest into one "others" entry, so a
 * folder with thousands of children still draws fast and legibly.
 */
export function capItems<T extends { size: number }>(items: T[], max: number, others: (size: number, count: number) => T): T[] {
  const sorted = [...items].sort((a, b) => b.size - a.size);
  if (sorted.length <= max) return sorted;
  const rest = sorted.slice(max - 1);
  return [...sorted.slice(0, max - 1), others(rest.reduce((a, r) => a + r.size, 0), rest.length)];
}
