// Typed wrappers over the Tauri commands in src-tauri/src/main.rs.
import { invoke } from "@tauri-apps/api/core";
import { type Candidate, type CleanResult } from "./cleanup";
import { listen, UnlistenFn } from "@tauri-apps/api/event";

export interface Volume { mount: string; name: string; total: number; free: number }
export interface FileEntry { name: string; size: number; modified: number }
export interface FolderItem { id: number; name: string; path: string; size: number; files: number; cloudBytes: number; newest: number; hasChildren: boolean }
export interface FolderView { folder: FolderItem; trail: FolderItem[]; folders: FolderItem[]; files: FileEntry[]; smallBytes: number; smallFiles: number; unreadable: boolean }
export interface TopFile extends FileEntry { folderId: number; path: string }
export interface AgeBuckets { month: number; halfYear: number; year: number; older: number }
export interface Summary {
  root: string; total: number; files: number; folders: number; cloudBytes: number; unreadable: number;
  seconds: number; cancelled: boolean; heavy: FolderItem[]; topFiles: TopFile[]; byExt: [string, number][]; byAge: AgeBuckets;
}
export interface CityBuilding { id: number | null; name: string; size: number; kind: string; newest: number }
export interface CityView { folder: FolderItem; trail: FolderItem[]; districts: { folder: FolderItem; buildings: CityBuilding[] }[]; loose: CityBuilding[] }
export interface ScanProgress { files: number; folders: number; bytes: number; current: string }

export const api = {
  listVolumes: () => invoke<Volume[]>("list_volumes"),
  homeFolder: () => invoke<string | null>("home_folder"),
  startScan: (path: string) => invoke<void>("start_scan", { path }),
  cancelScan: () => invoke<boolean>("cancel_scan"),
  scanSummary: () => invoke<Summary | null>("scan_summary"),
  folder: (id: number) => invoke<FolderView>("folder", { id }),
  city: (id: number) => invoke<CityView>("city", { id }),
  rescan: () => invoke<void>("rescan"),
  findCleanup: () => invoke<Candidate[]>("find_cleanup"),
  clean: (paths: string[]) => invoke<CleanResult>("clean", { paths }),
  openMini: () => invoke<void>("open_mini"),
  expandMain: () => invoke<void>("expand_main"),
  reveal: (path: string) => invoke<void>("reveal", { path }),
  onStarted: (cb: (path: string) => void): Promise<UnlistenFn> => listen<string>("scan-started", e => cb(e.payload)),
  onProgress: (cb: (p: ScanProgress) => void): Promise<UnlistenFn> => listen<ScanProgress>("scan-progress", e => cb(e.payload)),
  onDone: (cb: (s: Summary) => void): Promise<UnlistenFn> => listen<Summary>("scan-done", e => cb(e.payload)),
};
