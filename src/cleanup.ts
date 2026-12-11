// Pure helpers for the cleanup screen: grouping, selection totals, and the
// exact list of paths sent to the Recycle Bin. Nothing is ever pre-selected.
export interface Candidate {
  id: string; group: "cache" | "temp" | "project"; label: string; paths: string[]; size: number;
  why: string; comesBack: string; newest: number; stale: boolean; warning: string | null;
}
export interface CleanResult { moved: string[]; freed: number; failed: [string, string][] }

export const GROUPS: { key: Candidate["group"]; title: string; blurb: string }[] = [
  { key: "cache", title: "Download caches", blurb: "Copies of things already downloaded. Tools fetch them again when needed." },
  { key: "temp", title: "Temporary files", blurb: "Leftovers older than a day." },
  { key: "project", title: "Project build output", blurb: "Made again by an install or a build. Your source code is never listed." },
];

/** Candidates per group, biggest first; empty groups left out. */
export function grouped(items: Candidate[]): { key: Candidate["group"]; title: string; blurb: string; items: Candidate[]; size: number }[] {
  return GROUPS.map(g => {
    const list = items.filter(c => c.group === g.key).sort((a, b) => b.size - a.size);
    return { ...g, items: list, size: list.reduce((s, c) => s + c.size, 0) };
  }).filter(g => g.items.length > 0);
}

/** Bytes and count of the ticked candidates. */
export function selectionTotal(items: Candidate[], picked: Set<string>): { count: number; size: number } {
  const chosen = items.filter(c => picked.has(c.id));
  return { count: chosen.length, size: chosen.reduce((s, c) => s + c.size, 0) };
}

/** Exactly the paths of the ticked candidates, nothing else. */
export function pathsToMove(items: Candidate[], picked: Set<string>): string[] {
  return items.filter(c => picked.has(c.id)).flatMap(c => c.paths);
}

/** Ticks or unticks one candidate, returning a new set. */
export function toggle(picked: Set<string>, id: string): Set<string> {
  const next = new Set(picked);
  if (next.has(id)) next.delete(id); else next.add(id);
  return next;
}

/** Ticks every candidate not used lately and without a warning (the low-risk ones). */
export function pickStale(items: Candidate[], picked: Set<string>): Set<string> {
  const next = new Set(picked);
  for (const c of items) if (c.stale && !c.warning) next.add(c.id);
  return next;
}
