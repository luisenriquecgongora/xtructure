// Typed wrappers over the Tauri commands in src-tauri/src/main.rs.
import { invoke } from "@tauri-apps/api/core";
import { type Candidate, type CleanResult } from "./cleanup";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { type MemoryAlert, type MemoryPoint, type MemorySample } from "./memory";

export interface Volume { mount: string; name: string; total: number; free: number }
export interface FileEntry { name: string; size: number; modified: number }
export interface FolderItem { id: number; name: string; path: string; size: number; files: number; cloudBytes: number; newest: number; hasChildren: boolean }
export interface FolderView { folder: FolderItem; trail: FolderItem[]; folders: FolderItem[]; files: FileEntry[]; smallBytes: number; smallFiles: number; unreadable: boolean }
export interface TopFile extends FileEntry { folderId: number; path: string }
export interface AgeBuckets { month: number; halfYear: number; year: number; older: number }
export interface Summary {
  root: string; total: number; files: number; folders: number; cloudBytes: number; unreadable: number;
  seconds: number; cancelled: boolean; scannedAt?: number; heavy: FolderItem[]; topFiles: TopFile[]; byExt: [string, number][]; byAge: AgeBuckets;
}
export interface CachedScanInfo { path: string; scannedAt: number }
export interface SearchHit { kind: "folder" | "file"; folderId: number; name: string; path: string; size: number }
export interface GrowthEntry { id: number; name: string; path: string; delta: number; current: number }
export interface GrowthDiff { prevScannedAt: number; curScannedAt: number; deltaTotal: number; grew: GrowthEntry[]; shrank: GrowthEntry[] }
export interface Advisory { id: string; title: string; path: string; size: number; why: string; command: string }
export interface PeekFolderItem { name: string; path: string }
export interface PeekFileItem { name: string; path: string; size: number }
export interface PeekView { path: string; name: string; parent: string | null; folders: PeekFolderItem[]; files: PeekFileItem[]; unreadable: boolean }
export interface CityBuilding { id: number | null; name: string; size: number; kind: string; newest: number }
export interface CityView { folder: FolderItem; trail: FolderItem[]; districts: { folder: FolderItem; buildings: CityBuilding[] }[]; loose: CityBuilding[] }
export interface ScanProgress { files: number; folders: number; bytes: number; current: string }

export type DockEdge = "left" | "right" | "top" | "bottom";

export const api = {
  listVolumes: () => invoke<Volume[]>("list_volumes"),
  homeFolder: () => invoke<string | null>("home_folder"),
  peekFolder: (path: string) => invoke<PeekView>("peek_folder", { path }),
  cachedScans: () => invoke<CachedScanInfo[]>("cached_scans"),
  startScan: (path: string, force?: boolean) => invoke<void>("start_scan", force ? { path, force: true } : { path }),
  cancelScan: () => invoke<boolean>("cancel_scan"),
  scanSummary: () => invoke<Summary | null>("scan_summary"),
  scanGrowth: () => invoke<GrowthDiff | null>("scan_growth"),
  searchScan: (query: string) => invoke<SearchHit[]>("search_scan", { query }),
  folder: (id: number) => invoke<FolderView>("folder", { id }),
  city: (id: number) => invoke<CityView>("city", { id }),
  rescan: () => invoke<void>("rescan"),
  findCleanup: () => invoke<Candidate[]>("find_cleanup"),
  findAdvisories: () => invoke<Advisory[]>("find_advisories"),
  clean: (paths: string[]) => invoke<CleanResult>("clean", { paths }),
  openMini: () => invoke<void>("open_mini"),
  getMiniDock: () => invoke<DockEdge>("get_mini_dock"),
  dockMini: (edge: DockEdge) => invoke<DockEdge>("dock_mini", { edge }),
  showMiniMenu: () => invoke<void>("show_mini_menu"),
  setMiniWidth: (width: number, anchorRight: boolean) => invoke<number>("set_mini_width", { width, anchorRight }),
  setMiniHeight: (height: number, anchorBottom: boolean) => invoke<number>("set_mini_height", { height, anchorBottom }),
  minimizeMini: () => invoke<void>("minimize_mini"),
  expandMain: (view?: "storage" | "memory") => invoke<void>("expand_main", view ? { view } : {}),
  reveal: (path: string) => invoke<void>("reveal", { path }),
  memoryNow: () => invoke<MemorySample | null>("memory_now"),
  memoryHistory: (seconds: number) => invoke<MemoryPoint[]>("memory_history", { seconds }),
  memoryAlerts: () => invoke<MemoryAlert[]>("memory_alerts"),
  unloadModel: (name: string) => invoke<void>("unload_model", { name }),
  onMemory: (cb: (s: MemorySample) => void): Promise<UnlistenFn> => listen<MemorySample>("memory-sample", e => cb(e.payload)),
  onMemoryAlerts: (cb: (a: MemoryAlert[]) => void): Promise<UnlistenFn> => listen<MemoryAlert[]>("memory-alerts", e => cb(e.payload)),
  onOpenView: (cb: (view: string) => void): Promise<UnlistenFn> => listen<string>("open-view", e => cb(e.payload)),
  onMiniDock: (cb: (dock: DockEdge) => void): Promise<UnlistenFn> => listen<DockEdge>("mini-dock", e => cb(e.payload)),
  onStarted: (cb: (path: string) => void): Promise<UnlistenFn> => listen<string>("scan-started", e => cb(e.payload)),
  onProgress: (cb: (p: ScanProgress) => void): Promise<UnlistenFn> => listen<ScanProgress>("scan-progress", e => cb(e.payload)),
  onSnapshot: (cb: (s: Summary) => void): Promise<UnlistenFn> => listen<Summary>("scan-snapshot", e => cb(e.payload)),
  onDone: (cb: (s: Summary) => void): Promise<UnlistenFn> => listen<Summary>("scan-done", e => cb(e.payload)),
};
