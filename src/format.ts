// Display helpers: sizes, shares, ages, and the colour family of a file type.

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** A size split for narrow places: number and unit on separate lines ("63", "GB"). */
export function compactBytes(n: number): [string, string] {
  const [num, unit] = formatBytes(n).split(" ");
  const v = Number(num);
  return [v >= 10 ? String(Math.round(v)) : num, unit];
}

export function percent(part: number, whole: number): string {
  if (!whole) return "0%";
  const p = (part / whole) * 100;
  return p >= 10 ? `${Math.round(p)}%` : p >= 0.1 ? `${p.toFixed(1)}%` : "<0.1%";
}

/** "3 days ago", "5 months ago"… from seconds since 1970; "" when unknown. */
export function ago(seconds: number, now = Date.now() / 1000): string {
  if (!seconds) return "";
  const d = Math.max(0, Math.floor((now - seconds) / 86400));
  if (d < 1) return "today";
  if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`;
  const m = Math.max(1, Math.floor(d / 30.4));
  if (m < 12) return `${m} month${m === 1 ? "" : "s"} ago`;
  const y = Math.floor(d / 365);
  return `${y} year${y === 1 ? "" : "s"} ago`;
}

export type Family = "video" | "audio" | "image" | "archive" | "code" | "binary" | "disk" | "document" | "other";

const FAMILIES: Record<Exclude<Family, "other">, string[]> = {
  video: ["mp4", "mov", "mkv", "avi", "webm", "m4v", "wmv"],
  audio: ["mp3", "wav", "flac", "aac", "m4a", "ogg", "aiff", "aif", "flp", "als"],
  image: ["jpg", "jpeg", "png", "gif", "webp", "heic", "raw", "cr2", "nef", "psd", "tif", "tiff", "bmp", "svg"],
  archive: ["zip", "7z", "rar", "tar", "gz", "zst", "xz", "bz2", "pack", "iso", "msi", "dmg", "cab"],
  code: ["js", "ts", "tsx", "jsx", "map", "py", "rs", "rlib", "rmeta", "pdb", "o", "obj", "lib", "a", "d", "json", "node", "wasm"],
  binary: ["exe", "dll", "sys", "so", "dylib", "bin", "dat"],
  disk: ["vhdx", "vhd", "vmdk", "qcow2", "img", "etl", "db", "sqlite", "ldb", "log"],
  document: ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "csv"],
};

export function familyOf(name: string): Family {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  for (const [fam, exts] of Object.entries(FAMILIES)) if (exts.includes(ext)) return fam as Family;
  return "other";
}

export const FAMILY_COLORS: Record<Family | "folder" | "small" | "others", string> = {
  folder: "#2F5DA9",
  video: "#7C3AED",
  audio: "#0E9F6E",
  image: "#D97706",
  archive: "#CA8A04",
  code: "#0891B2",
  binary: "#6B7280",
  disk: "#B42318",
  document: "#9D174D",
  other: "#94A3B8",
  small: "#CBD5E1",
  others: "#E2E8F0",
};
