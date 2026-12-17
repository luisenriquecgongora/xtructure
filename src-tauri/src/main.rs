#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! XTRUCTURE desktop backend: Tauri commands over the scanner (scan.rs) and the
//! views built from a finished scan (insights.rs). Everything here only reads the
//! disk; nothing is deleted or moved.

mod cleanup;
mod insights;
mod monitor;
mod scan;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::menu::{CheckMenuItemBuilder, MenuBuilder};
use tauri::{Emitter, Manager, State};

#[derive(Debug, Serialize)]
struct ApiError {
    message: String,
}
impl From<String> for ApiError {
    fn from(message: String) -> Self {
        ApiError { message }
    }
}
impl From<&str> for ApiError {
    fn from(message: &str) -> Self {
        ApiError { message: message.into() }
    }
}

#[derive(Default)]
struct AppState {
    scan: Mutex<Option<Arc<scan::Scan>>>,
    /// Per-root in-memory cache of completed scans so switching between C: and F: is instant.
    scan_cache: Mutex<HashMap<String, Arc<scan::Scan>>>,
    progress: Mutex<Option<Arc<scan::Progress>>>,
    /// Folder of the last scan started, for Rescan in the mini window.
    last_root: Mutex<Option<String>>,
    /// Paths the cleanup advisor last offered: the only ones `clean` will move.
    offered: Arc<Mutex<Vec<String>>>,
    /// Live memory samples, the last hour, and alerts (filled by the sampler thread).
    memory: Arc<Mutex<monitor::Monitor>>,
    /// Folder of the 7-day memory history file.
    data_dir: Mutex<Option<PathBuf>>,
    /// Which screen edge the mini bar is currently docked to.
    mini_dock: Mutex<Dock>,
    /// Whether the mini bar stretches across the full height (or width) of its edge.
    mini_full_span: Mutex<bool>,
    /// Whether the mini bar registers as a Windows AppBar so maximized windows never overlap it.
    mini_reserve: Mutex<bool>,
    /// Set while the mini bar is minimized to the taskbar: restoring XTRUCTURE from the
    /// taskbar brings the bar back instead of leaving the full window open.
    mini_minimized: Mutex<bool>,
    /// Live HWND currently registered with SHAppBarMessage(ABM_NEW), if any.
    #[cfg(windows)]
    appbar_hwnd: Mutex<Option<isize>>,
}

fn unix_now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Samples memory every 2 s for the life of the app: keeps the last hour, writes
/// minute records to the history file, raises alerts as Windows notifications and
/// sends every sample to all windows as `memory-sample`.
fn start_memory_sampler(app: tauri::AppHandle, memory: Arc<Mutex<monitor::Monitor>>, history: Option<PathBuf>) {
    use tauri_plugin_notification::NotificationExt;
    std::thread::spawn(move || {
        if let Some(h) = &history {
            monitor::trim_history(h, unix_now());
        }
        let mut sampler = monitor::Sampler::new();
        let mut alerts = monitor::Alerts::default();
        let mut last = std::time::Instant::now();
        loop {
            let elapsed = last.elapsed().as_secs_f64();
            last = std::time::Instant::now();
            let sample = sampler.sample(unix_now(), elapsed);
            let new_alerts = alerts.check(&sample);
            for a in &new_alerts {
                let _ = app.notification().builder().title(format!("XTRUCTURE: {}", a.title)).body(&a.body).show();
            }
            let _ = app.emit("memory-sample", &sample);
            let closed = {
                let mut m = memory.lock().unwrap();
                m.add_alerts(&new_alerts);
                m.record(sample)
            };
            if let (Some(p), Some(h)) = (closed, &history) {
                monitor::append_history(h, &p);
            }
            if !new_alerts.is_empty() {
                let _ = app.emit("memory-alerts", &new_alerts);
            }
            std::thread::sleep(Duration::from_secs(monitor::SAMPLE_SECS));
        }
    });
}

/// The newest memory sample (None in the first two seconds).
#[tauri::command]
fn memory_now(state: State<'_, AppState>) -> Option<monitor::Sample> {
    state.memory.lock().unwrap().latest.clone()
}

/// Memory history for the last `seconds`: live 2-second points up to an hour,
/// minute records (averages and peaks) from the history file beyond that.
#[tauri::command]
fn memory_history(state: State<'_, AppState>, seconds: i64) -> Vec<monitor::Point> {
    let since = unix_now() - seconds;
    if seconds <= 3600 {
        return state.memory.lock().unwrap().live.iter().filter(|p| p.t >= since).copied().collect();
    }
    let dir = state.data_dir.lock().unwrap().clone();
    let mut pts = dir.map(|d| monitor::read_history(&monitor::history_file(&d), since)).unwrap_or_default();
    // Add the minute in progress so the chart reaches "now".
    if let Some(p) = monitor::minute_record(&state.memory.lock().unwrap().minute) {
        pts.push(p);
    }
    pts
}

/// The last 100 alerts, newest first.
#[tauri::command]
fn memory_alerts(state: State<'_, AppState>) -> Vec<monitor::Alert> {
    state.memory.lock().unwrap().alerts.iter().cloned().collect()
}

/// Unloads a local model from Ollama right away (frees its VRAM and RAM).
#[tauri::command]
async fn unload_model(name: String) -> Result<(), ApiError> {
    tauri::async_runtime::spawn_blocking(move || monitor::unload_model(&name)).await.map_err(|e| ApiError::from(e.to_string()))?.map_err(ApiError::from)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Volume {
    mount: String,
    name: String,
    total: u64,
    free: u64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ProgressEvent {
    files: u64,
    folders: u64,
    bytes: u64,
    current: String,
}

/// Drives and mounted volumes with their size and free space.
/// On macOS, filters out internal APFS system helper mounts (`/System/Volumes/*`).
#[tauri::command]
fn list_volumes() -> Vec<Volume> {
    let Ok(disks) = sysinfo::Disks::new_with_refreshed_list() else { return vec![] };
    let mut out: Vec<Volume> = disks
        .iter()
        .filter(|d| {
            let m = d.mount_point().to_string_lossy();
            #[cfg(target_os = "macos")]
            if m.starts_with("/System/Volumes/") || m == "/dev" {
                return false;
            }
            let _ = m;
            d.total_space() > 0
        })
        .map(|d| Volume {
            mount: d.mount_point().to_string_lossy().into_owned(),
            name: d.name().to_string_lossy().into_owned(),
            total: d.total_space(),
            free: d.available_space(),
        })
        .collect();
    out.sort_by(|a, b| a.mount.cmp(&b.mount));
    out.dedup_by(|a, b| a.mount == b.mount);
    out
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PeekFolderItem {
    name: String,
    path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PeekFileItem {
    name: String,
    path: String,
    size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PeekView {
    path: String,
    name: String,
    parent: Option<String>,
    folders: Vec<PeekFolderItem>,
    files: Vec<PeekFileItem>,
    unreadable: bool,
}

/// Instant (< 5 ms) single-level folder listing without crawling subfolders.
/// Lets users browse any drive or directory on-demand before deciding which
/// folder (if any) to run a full size scan on.
#[tauri::command]
fn peek_folder(path: String) -> Result<PeekView, ApiError> {
    let root = PathBuf::from(&path);
    if !root.is_dir() {
        return Err(format!("{path} is not a folder").into());
    }
    let name = root.file_name().map(|n| n.to_string_lossy().into_owned()).filter(|n| !n.is_empty()).unwrap_or_else(|| path.clone());
    let parent = root.parent().map(|p| p.to_string_lossy().into_owned()).filter(|p| !p.is_empty() && p != &path);
    let mut folders = Vec::new();
    let mut files = Vec::new();
    let mut unreadable = false;
    match std::fs::read_dir(&root) {
        Ok(rd) => {
            for e in rd.flatten() {
                let Ok(ft) = e.file_type() else { continue };
                if ft.is_symlink() {
                    continue;
                }
                let p = e.path();
                let entry_name = e.file_name().to_string_lossy().into_owned();
                if ft.is_dir() {
                    folders.push(PeekFolderItem { name: entry_name, path: p.to_string_lossy().into_owned() });
                } else {
                    let size = e.metadata().map(|m| m.len()).unwrap_or(0);
                    files.push(PeekFileItem { name: entry_name, path: p.to_string_lossy().into_owned(), size });
                }
            }
        }
        Err(_) => unreadable = true,
    }
    folders.sort_by(|a, b| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()));
    files.sort_by(|a, b| b.size.cmp(&a.size));
    Ok(PeekView { path, name, parent, folders, files, unreadable })
}

/// The user's home folder, the default place to scan without admin rights.
#[tauri::command]
fn home_folder() -> Option<String> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(|p| PathBuf::from(p).to_string_lossy().into_owned())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CachedScanInfo {
    path: String,
    scanned_at: i64,
}

/// Lists cached drive/folder snapshots (in RAM + on disk) so the UI can show
/// which drives open instantaneously without re-crawling.
#[tauri::command]
fn cached_scans(state: State<'_, AppState>) -> Vec<CachedScanInfo> {
    let mut by_key: HashMap<String, CachedScanInfo> = HashMap::new();
    if let Some(dir) = state.data_dir.lock().unwrap().clone() {
        for (path, scanned_at) in scan::list_cached(&dir) {
            by_key.insert(scan::cache_key(&path), CachedScanInfo { path, scanned_at });
        }
    }
    for (k, s) in state.scan_cache.lock().unwrap().iter() {
        by_key.insert(
            k.clone(),
            CachedScanInfo { path: s.root_path.to_string_lossy().into_owned(), scanned_at: s.scanned_at },
        );
    }
    by_key.into_values().collect()
}

/// Opens a cached snapshot for `path` instantly when available (unless `force` is true),
/// or starts scanning `path` in the background. Progress arrives as `scan-progress`;
/// `scan-done` carries the summary.
#[tauri::command]
fn start_scan(app: tauri::AppHandle, state: State<'_, AppState>, path: String, force: Option<bool>) -> Result<(), ApiError> {
    let root = PathBuf::from(&path);
    if !root.is_dir() {
        return Err(format!("{path} is not a folder").into());
    }
    *state.last_root.lock().unwrap() = Some(path.clone());
    let key = scan::cache_key(&path);

    if !force.unwrap_or(false) {
        let cached = state.scan_cache.lock().unwrap().get(&key).cloned().or_else(|| {
            let dir = state.data_dir.lock().unwrap().clone()?;
            let loaded = Arc::new(scan::load_cache(&dir, &path)?);
            state.scan_cache.lock().unwrap().insert(key.clone(), loaded.clone());
            Some(loaded)
        });
        if let Some(hit) = cached {
            let summary = insights::summary(&hit);
            *state.scan.lock().unwrap() = Some(hit);
            let _ = app.emit("scan-done", summary);
            return Ok(());
        }
    }

    let _ = app.emit("scan-started", path.clone());
    {
        let mut cur = state.progress.lock().unwrap();
        if let Some(p) = cur.as_ref() {
            p.cancel.store(true, Ordering::Relaxed);
        }
        *cur = Some(Arc::new(scan::Progress::default()));
    }
    let progress = state.progress.lock().unwrap().clone().unwrap();
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 16);

    // Progress ticker: stops when the scan's progress object is dropped by the worker.
    let ticker = Arc::downgrade(&progress);
    let app_tick = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(200));
        let Some(p) = ticker.upgrade() else { break };
        let ev = ProgressEvent {
            files: p.files.load(Ordering::Relaxed),
            folders: p.dirs.load(Ordering::Relaxed),
            bytes: p.bytes.load(Ordering::Relaxed),
            current: p.current.lock().map(|c| c.clone()).unwrap_or_default(),
        };
        let _ = app_tick.emit("scan-progress", ev);
    });

    std::thread::spawn(move || {
        let app_snap = app.clone();
        let prog_snap = Arc::clone(&progress);
        let mut result = scan::run_with_snapshots(&root, threads, &progress, Some(Duration::from_millis(1500)), move |partial| {
            let state = app_snap.state::<AppState>();
            let current = state.progress.lock().unwrap().as_ref().map(|p| Arc::ptr_eq(p, &prog_snap)).unwrap_or(false);
            if !current {
                return;
            }
            let summary = insights::summary(&partial);
            *state.scan.lock().unwrap() = Some(Arc::new(partial));
            let _ = app_snap.emit("scan-snapshot", summary);
        });
        result.scanned_at = unix_now();
        let state = app.state::<AppState>();
        // A newer scan may have started meanwhile; only the current one is kept.
        let current = state.progress.lock().unwrap().as_ref().map(|p| Arc::ptr_eq(p, &progress)).unwrap_or(false);
        if !current {
            return;
        }
        let summary = insights::summary(&result);
        let arc = Arc::new(result);
        *state.scan.lock().unwrap() = Some(arc.clone());
        if !arc.cancelled {
            state.scan_cache.lock().unwrap().insert(key, arc.clone());
            if let Some(dir) = state.data_dir.lock().unwrap().clone() {
                let to_save = arc.clone();
                std::thread::spawn(move || scan::save_cache(&dir, &to_save));
            }
        }
        *state.progress.lock().unwrap() = None;
        drop(progress);
        let _ = app.emit("scan-done", summary);
    });
    Ok(())
}

#[tauri::command]
fn cancel_scan(state: State<'_, AppState>) -> bool {
    match state.progress.lock().unwrap().as_ref() {
        Some(p) => {
            p.cancel.store(true, Ordering::Relaxed);
            true
        }
        None => false,
    }
}

/// The last finished scan's summary, if any (after a window reload).
#[tauri::command]
fn scan_summary(state: State<'_, AppState>) -> Option<insights::Summary> {
    state.scan.lock().unwrap().as_ref().map(|s| insights::summary(s))
}

/// One folder of the last scan: its child folders, big files and the rest.
#[tauri::command]
fn folder(state: State<'_, AppState>, id: u32) -> Result<insights::FolderView, ApiError> {
    let guard = state.scan.lock().unwrap();
    let s = guard.as_ref().ok_or("no scan yet")?;
    insights::folder_view(s, id).ok_or_else(|| "unknown folder".into())
}

/// One folder of the last scan as a city: child folders as districts, their contents as buildings.
#[tauri::command]
fn city(state: State<'_, AppState>, id: u32) -> Result<insights::CityView, ApiError> {
    let guard = state.scan.lock().unwrap();
    let s = guard.as_ref().ok_or("no scan yet")?;
    insights::city_view(s, id, 36, 24).ok_or_else(|| "unknown folder".into())
}

/// Instant multi-token search across folders and big files in the active scan.
#[tauri::command]
fn search_scan(state: State<'_, AppState>, query: String) -> Vec<insights::SearchHit> {
    let guard = state.scan.lock().unwrap();
    let Some(s) = guard.as_ref() else { return vec![] };
    insights::search_scan(s, &query, 40)
}

/// Compares the active scan against its previous cached snapshot on disk ("What grew?").
#[tauri::command]
fn scan_growth(state: State<'_, AppState>) -> Option<insights::GrowthDiff> {
    let cur = state.scan.lock().unwrap().clone()?;
    let dir = state.data_dir.lock().unwrap().clone()?;
    let prev = scan::load_prev_cache(&dir, &cur.root_path.to_string_lossy())?;
    Some(insights::growth_diff(&prev, &cur, 10 * 1024 * 1024, 6))
}

/// Guided read-only advisories (WSL2/Docker `.vhdx` compaction and Windows `WinSxS` DISM).
#[tauri::command]
async fn find_advisories(state: State<'_, AppState>) -> Result<Vec<cleanup::Advisory>, ApiError> {
    let scan = state.scan.lock().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
        cleanup::find_advisories(home.as_deref(), scan.as_deref())
    })
    .await
    .map_err(|e| ApiError::from(e.to_string()))
}

/// Finds caches, temp files and project build output that can be removed safely.
/// Measuring takes a few seconds, so it runs off the main thread.
#[tauri::command]
async fn find_cleanup(state: State<'_, AppState>) -> Result<Vec<cleanup::Candidate>, ApiError> {
    let scan = state.scan.lock().unwrap().clone();
    let offered = state.offered.clone();
    let found = tauri::async_runtime::spawn_blocking(move || {
        let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
        cleanup::find(home.as_deref(), scan.as_deref())
    })
    .await
    .map_err(|e| ApiError::from(e.to_string()))?;
    *offered.lock().unwrap() = found.iter().flat_map(|c| c.paths.clone()).collect();
    Ok(found)
}

/// Moves the items the user ticked to the Recycle Bin (never a permanent delete).
#[tauri::command]
async fn clean(state: State<'_, AppState>, paths: Vec<String>) -> Result<cleanup::CleanResult, ApiError> {
    let allowed = state.offered.lock().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || cleanup::to_recycle_bin(&paths, &allowed))
        .await
        .map_err(|e| ApiError::from(e.to_string()))
}

/// Forces a fresh scan of the last scanned folder (bypassing the cache).
#[tauri::command]
fn rescan(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), ApiError> {
    let root = state.last_root.lock().unwrap().clone().ok_or("nothing scanned yet")?;
    start_scan(app, state, root, Some(true))
}

/// Which edge of the screen the mini bar is docked to.
#[derive(Serialize, serde::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Dock {
    Left,
    #[default]
    Right,
    Top,
    Bottom,
}

impl Dock {
    pub fn is_horizontal(self) -> bool {
        matches!(self, Dock::Top | Dock::Bottom)
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "left" => Some(Dock::Left),
            "right" => Some(Dock::Right),
            "top" => Some(Dock::Top),
            "bottom" => Some(Dock::Bottom),
            _ => None,
        }
    }
}

/// Default width of the mini bar: an ultra-thin micro-strip (20 logical px).
/// Without Win32 WS_OVERLAPPEDWINDOW, Windows renders it down to 16-20 px;
/// width/height changes happen via set_mini_width / set_mini_height.
pub const MINI_BAR_WIDTH: f64 = 20.0;
pub const MINI_MIN_WIDTH: f64 = 16.0;
pub const MINI_MAX_WIDTH: f64 = 240.0;
pub const MINI_WIDE_WIDTH: f64 = 148.0;
pub const MINI_BAR_HEIGHT: f64 = 24.0;
const MINI_MIN_H_HEIGHT: f64 = 20.0;
const MINI_MAX_H_HEIGHT: f64 = 80.0;
const MINI_MIN_HEIGHT: f64 = 240.0;
/// Bumped so saved mini.json placements pick up the ultra-thin 20 px default.
pub const MINI_PLACE_VERSION: u8 = 5;

/// Size and place of the mini bar docked to any screen edge.
/// When `full_span` is true, stretches 100 % along its docked edge (full height on
/// Left/Right, full width on Top/Bottom). Logical pixels: (x, y, width, height).
pub fn dock_rect(dock: Dock, screen_w: f64, screen_h: f64, full_span: bool) -> (f64, f64, f64, f64) {
    match dock {
        Dock::Right => {
            let w = MINI_BAR_WIDTH.min(screen_w);
            let h = if full_span { screen_h } else { (screen_h * 0.84).round().clamp(MINI_MIN_HEIGHT.min(screen_h), screen_h) };
            (screen_w - w, if full_span { 0.0 } else { ((screen_h - h) / 2.0).round() }, w, h)
        }
        Dock::Left => {
            let w = MINI_BAR_WIDTH.min(screen_w);
            let h = if full_span { screen_h } else { (screen_h * 0.84).round().clamp(MINI_MIN_HEIGHT.min(screen_h), screen_h) };
            (0.0, if full_span { 0.0 } else { ((screen_h - h) / 2.0).round() }, w, h)
        }
        Dock::Top => {
            let w = if full_span { screen_w } else { (screen_w * 0.65).round().clamp(360.0_f64.min(screen_w), screen_w) };
            let h = MINI_BAR_HEIGHT.min(screen_h);
            (if full_span { 0.0 } else { ((screen_w - w) / 2.0).round() }, 0.0, w, h)
        }
        Dock::Bottom => {
            let w = if full_span { screen_w } else { (screen_w * 0.65).round().clamp(360.0_f64.min(screen_w), screen_w) };
            let h = MINI_BAR_HEIGHT.min(screen_h);
            (if full_span { 0.0 } else { ((screen_w - w) / 2.0).round() }, (screen_h - h).max(0.0), w, h)
        }
    }
}

/// Default right-edge placement (shortcut for `dock_rect(Dock::Right, ..., false)`).
pub fn mini_bar_rect(screen_w: f64, screen_h: f64) -> (f64, f64, f64, f64) {
    dock_rect(Dock::Right, screen_w, screen_h, false)
}

/// Where the user last left the mini bar (logical pixels), saved in mini.json.
#[derive(Serialize, serde::Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct MiniPlace {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    #[serde(default)]
    pub dock: Dock,
    #[serde(default)]
    pub full_span: bool,
    #[serde(default)]
    pub reserve_space: bool,
    #[serde(default)]
    pub v: u8,
}

/// Keeps a saved place usable on the current screen: width and height within
/// limits for its dock orientation, and the whole bar on screen.
pub fn clamp_place(p: MiniPlace, screen_w: f64, screen_h: f64) -> MiniPlace {
    let (w, h) = if p.dock.is_horizontal() {
        (p.w.clamp(MINI_MIN_HEIGHT.min(screen_w), screen_w), p.h.clamp(MINI_MIN_H_HEIGHT.min(screen_h), MINI_MAX_H_HEIGHT.min(screen_h)))
    } else {
        (p.w.clamp(MINI_MIN_WIDTH, MINI_MAX_WIDTH.min(screen_w)), p.h.clamp(MINI_MIN_HEIGHT.min(screen_h), screen_h))
    };
    MiniPlace {
        x: p.x.clamp(0.0, (screen_w - w).max(0.0)),
        y: p.y.clamp(0.0, (screen_h - h).max(0.0)),
        w,
        h,
        dock: p.dock,
        full_span: p.full_span,
        reserve_space: p.reserve_space,
        v: MINI_PLACE_VERSION,
    }
}

/// Restores a saved mini bar placement, or falls back to the thin right-edge default
/// when none exists or when it came from an older version.
pub fn restore_place(saved: Option<MiniPlace>, screen_w: f64, screen_h: f64) -> MiniPlace {
    match saved {
        Some(p) if p.v >= MINI_PLACE_VERSION => clamp_place(p, screen_w, screen_h),
        _ => {
            let (x, y, w, h) = mini_bar_rect(screen_w, screen_h);
            MiniPlace { x, y, w, h, dock: Dock::Right, full_span: false, reserve_space: false, v: MINI_PLACE_VERSION }
        }
    }
}

/// Computes the new (x, width) when resizing horizontally from either edge.
pub fn resized_mini_span(x: f64, old_w: f64, target_w: f64, anchor_right: bool, screen_w: f64, horizontal: bool) -> (f64, f64) {
    let (min_w, max_w) = if horizontal { (MINI_MIN_HEIGHT.min(screen_w), screen_w) } else { (MINI_MIN_WIDTH, MINI_MAX_WIDTH.min(screen_w)) };
    let w = target_w.clamp(min_w, max_w).round();
    let new_x = if anchor_right { x + old_w - w } else { x };
    (new_x.clamp(0.0, (screen_w - w).max(0.0)).round(), w)
}

/// Computes the new (y, height) when resizing vertically from the top or bottom edge.
pub fn resized_mini_height(y: f64, old_h: f64, target_h: f64, anchor_bottom: bool, screen_h: f64, horizontal: bool) -> (f64, f64) {
    let (min_h, max_h) = if horizontal { (MINI_MIN_H_HEIGHT.min(screen_h), MINI_MAX_H_HEIGHT.min(screen_h)) } else { (MINI_MIN_HEIGHT.min(screen_h), screen_h) };
    let h = target_h.clamp(min_h, max_h).round();
    let new_y = if anchor_bottom { y + old_h - h } else { y };
    (new_y.clamp(0.0, (screen_h - h).max(0.0)).round(), h)
}

fn mini_file(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("mini.json"))
}

fn save_mini_place(app: &tauri::AppHandle, win: &tauri::WebviewWindow) {
    let (Ok(pos), Ok(size), Ok(scale)) = (win.outer_position(), win.inner_size(), win.scale_factor()) else { return };
    let (pos, size) = (pos.to_logical::<f64>(scale), size.to_logical::<f64>(scale));
    let state = app.state::<AppState>();
    let dock = *state.mini_dock.lock().unwrap();
    let full_span = *state.mini_full_span.lock().unwrap();
    let reserve_space = *state.mini_reserve.lock().unwrap();
    if let Some(f) = mini_file(app) {
        if let Some(dir) = f.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let place = MiniPlace { x: pos.x, y: pos.y, w: size.width, h: size.height, dock, full_span, reserve_space, v: MINI_PLACE_VERSION };
        let _ = std::fs::write(f, serde_json::to_string(&place).unwrap_or_default());
    }
}

/// Usable primary monitor work area in logical pixels (excludes taskbar).
fn screen_logical_size(app: &tauri::AppHandle) -> (f64, f64) {
    app.primary_monitor()
        .ok()
        .flatten()
        .map(|m| {
            let s = m.work_area().size.to_logical::<f64>(m.scale_factor());
            (s.width, s.height)
        })
        .unwrap_or((1920.0, 1040.0))
}

/// On Windows, tao creates even `decorations(false).resizable(false)` windows with
/// `WS_CAPTION | WS_SYSMENU | ...` (`0x00CF0000`) and reapplies it on `show()`.
/// Windows enforces `SM_CXMIN` (~132-136 px) on any window with `WS_CAPTION`,
/// clamping a 34 px mini bar to ~132 px wide. Stripping `WS_OVERLAPPEDWINDOW` to
/// `WS_POPUP` after `show()` and setting the exact physical rect lets Windows
/// render it genuinely 28-34 px thin.
#[cfg(windows)]
fn apply_thin_popup_rect(win: &tauri::WebviewWindow, x: f64, y: f64, w: f64, h: f64) {
    const GWL_STYLE: i32 = -16;
    const WS_OVERLAPPEDWINDOW: isize = 0x00CF_0000;
    const WS_POPUP: isize = 0x8000_0000u32 as i32 as isize;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;

    #[link(name = "user32")]
    extern "system" {
        fn GetWindowLongPtrW(hwnd: isize, index: i32) -> isize;
        fn SetWindowLongPtrW(hwnd: isize, index: i32, new_long: isize) -> isize;
        fn SetWindowPos(hwnd: isize, after: isize, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
    }

    let (Ok(hwnd), Ok(scale)) = (win.hwnd(), win.scale_factor()) else { return };
    let raw = hwnd.0 as isize;
    let (px, py) = ((x * scale).round() as i32, (y * scale).round() as i32);
    let (pw, ph) = ((w * scale).round() as i32, (h * scale).round() as i32);
    // SAFETY: `raw` is a live HWND owned by `win`; we replace WS_OVERLAPPEDWINDOW
    // with WS_POPUP and apply the exact physical position/size with SWP_FRAMECHANGED.
    unsafe {
        let style = GetWindowLongPtrW(raw, GWL_STYLE);
        let next = (style & !WS_OVERLAPPEDWINDOW) | WS_POPUP;
        SetWindowLongPtrW(raw, GWL_STYLE, next);
        SetWindowPos(raw, 0, px, py, pw, ph, SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
    }
}

#[cfg(not(windows))]
fn apply_thin_popup_rect(win: &tauri::WebviewWindow, x: f64, y: f64, w: f64, h: f64) {
    let _ = win.set_size(tauri::LogicalSize::new(w, h));
    let _ = win.set_position(tauri::LogicalPosition::new(x, y));
}

/// Reserves a strip on the docked screen edge via the Windows Shell AppBar API
/// (`SHAppBarMessage`) so maximized windows automatically stop at the bar's edge
/// instead of overlapping it. Always unregistered via `appbar_remove` on hide/exit.
#[cfg(windows)]
mod appbar {
    use super::Dock;

    const ABM_NEW: u32 = 0;
    const ABM_REMOVE: u32 = 1;
    const ABM_QUERYPOS: u32 = 2;
    const ABM_SETPOS: u32 = 3;
    const ABE_LEFT: u32 = 0;
    const ABE_TOP: u32 = 1;
    const ABE_RIGHT: u32 = 2;
    const ABE_BOTTOM: u32 = 3;
    const GWL_STYLE: i32 = -16;
    const WS_OVERLAPPEDWINDOW: isize = 0x00CF_0000;
    const WS_POPUP: isize = 0x8000_0000u32 as i32 as isize;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    struct AppBarData {
        cb_size: u32,
        hwnd: isize,
        u_callback_message: u32,
        u_edge: u32,
        rc: Rect,
        l_param: isize,
    }

    #[link(name = "shell32")]
    extern "system" {
        fn SHAppBarMessage(dw_message: u32, p_data: *mut AppBarData) -> usize;
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetWindowLongPtrW(hwnd: isize, index: i32) -> isize;
        fn SetWindowLongPtrW(hwnd: isize, index: i32, new_long: isize) -> isize;
        fn SetWindowPos(hwnd: isize, after: isize, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
    }

    fn edge_of(dock: Dock) -> u32 {
        match dock {
            Dock::Left => ABE_LEFT,
            Dock::Right => ABE_RIGHT,
            Dock::Top => ABE_TOP,
            Dock::Bottom => ABE_BOTTOM,
        }
    }

    pub fn unregister(hwnd: isize) {
        let mut abd = AppBarData {
            cb_size: std::mem::size_of::<AppBarData>() as u32,
            hwnd,
            u_callback_message: 0,
            u_edge: 0,
            rc: Rect::default(),
            l_param: 0,
        };
        // SAFETY: `abd` matches Win32 APPBARDATA with cbSize set.
        unsafe {
            SHAppBarMessage(ABM_REMOVE, &mut abd);
        }
    }

    pub fn reserve(hwnd: isize, already_registered: bool, dock: Dock, thickness_px: i32, mon_x: i32, mon_y: i32, mon_w: i32, mon_h: i32) {
        let mut abd = AppBarData {
            cb_size: std::mem::size_of::<AppBarData>() as u32,
            hwnd,
            u_callback_message: 0x0400 + 42, // WM_USER + 42
            u_edge: edge_of(dock),
            rc: Rect { left: mon_x, top: mon_y, right: mon_x + mon_w, bottom: mon_y + mon_h },
            l_param: 0,
        };
        // SAFETY: `hwnd` is a live HWND owned by the mini window and `abd` matches APPBARDATA.
        unsafe {
            if !already_registered {
                SHAppBarMessage(ABM_NEW, &mut abd);
            }
            SHAppBarMessage(ABM_QUERYPOS, &mut abd);
            match dock {
                Dock::Left => abd.rc.right = abd.rc.left + thickness_px,
                Dock::Right => abd.rc.left = abd.rc.right - thickness_px,
                Dock::Top => abd.rc.bottom = abd.rc.top + thickness_px,
                Dock::Bottom => abd.rc.top = abd.rc.bottom - thickness_px,
            }
            SHAppBarMessage(ABM_SETPOS, &mut abd);
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
            let next = (style & !WS_OVERLAPPEDWINDOW) | WS_POPUP;
            SetWindowLongPtrW(hwnd, GWL_STYLE, next);
            SetWindowPos(
                hwnd,
                0,
                abd.rc.left,
                abd.rc.top,
                (abd.rc.right - abd.rc.left).max(1),
                (abd.rc.bottom - abd.rc.top).max(1),
                SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }
}

fn appbar_remove(app: &tauri::AppHandle) {
    #[cfg(windows)]
    {
        if let Some(hwnd) = app.state::<AppState>().appbar_hwnd.lock().unwrap().take() {
            appbar::unregister(hwnd);
        }
    }
    #[cfg(not(windows))]
    let _ = app;
}

fn appbar_sync(app: &tauri::AppHandle, win: &tauri::WebviewWindow, dock: Dock, thickness_logical: f64) {
    #[cfg(windows)]
    {
        let (Ok(hwnd), Ok(scale)) = (win.hwnd(), win.scale_factor()) else { return };
        let raw = hwnd.0 as isize;
        let (mx, my, mw, mh) = app
            .primary_monitor()
            .ok()
            .flatten()
            .map(|m| (m.position().x, m.position().y, m.size().width as i32, m.size().height as i32))
            .unwrap_or((0, 0, 1920, 1080));
        let thickness_px = (thickness_logical * scale).round().max(16.0) as i32;
        let state = app.state::<AppState>();
        let mut slot = state.appbar_hwnd.lock().unwrap();
        let already = *slot == Some(raw);
        if let Some(old) = *slot {
            if old != raw {
                appbar::unregister(old);
            }
        }
        appbar::reserve(raw, already, dock, thickness_px, mx, my, mw, mh);
        *slot = Some(raw);
    }
    #[cfg(not(windows))]
    let _ = (app, win, dock, thickness_logical);
}

/// Shows the mini bar (always on top, no frame) and hides the main window. It opens
/// where the user left it, or on the right edge the first time.
/// Async on purpose: building a window inside a synchronous command deadlocks on
/// Windows (the window appears but its page never loads and the command never returns).
#[tauri::command]
async fn open_mini(app: tauri::AppHandle) -> Result<(), ApiError> {
    let (sw, sh) = screen_logical_size(&app);
    let saved = mini_file(&app)
        .and_then(|f| std::fs::read_to_string(f).ok())
        .and_then(|t| serde_json::from_str::<MiniPlace>(&t).ok());
    let place = restore_place(saved, sw, sh);
    {
        let state = app.state::<AppState>();
        *state.mini_dock.lock().unwrap() = place.dock;
        *state.mini_full_span.lock().unwrap() = place.full_span;
        *state.mini_reserve.lock().unwrap() = place.reserve_space;
    }
    let mini = match app.get_webview_window("mini") {
        Some(w) => w,
        None => {
            let win = tauri::WebviewWindowBuilder::new(&app, "mini", tauri::WebviewUrl::App("index.html".into()))
                .title("XTRUCTURE mini")
                .inner_size(place.w, place.h)
                .position(place.x, place.y)
                .decorations(false)
                .shadow(false)
                .resizable(false)
                .skip_taskbar(true)
                .always_on_top(true)
                .build()
                .map_err(|e| ApiError::from(e.to_string()))?;
            // Remember where the user drags it, and always release AppBar space on close.
            let (app2, win2) = (app.clone(), win.clone());
            win.on_window_event(move |e| match e {
                tauri::WindowEvent::Moved(_) => save_mini_place(&app2, &win2),
                tauri::WindowEvent::Destroyed => appbar_remove(&app2),
                _ => {}
            });
            win
        }
    };
    mini.show().map_err(|e| ApiError::from(e.to_string()))?;
    let _ = mini.set_focus();
    if place.reserve_space {
        let thickness = if place.dock.is_horizontal() { place.h } else { place.w };
        appbar_sync(&app, &mini, place.dock, thickness);
    } else {
        appbar_remove(&app);
        apply_thin_popup_rect(&mini, place.x, place.y, place.w, place.h);
    }
    let _ = mini.emit("mini-dock", place.dock);
    save_mini_place(&app, &mini);
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }
    Ok(())
}

fn apply_dock(app: &tauri::AppHandle, dock: Dock) -> Result<Dock, ApiError> {
    let win = app.get_webview_window("mini").ok_or("mini window is not open")?;
    let state = app.state::<AppState>();
    let full_span = *state.mini_full_span.lock().unwrap();
    let reserve = *state.mini_reserve.lock().unwrap();
    *state.mini_dock.lock().unwrap() = dock;
    if reserve {
        let thickness = if dock.is_horizontal() { MINI_BAR_HEIGHT } else { MINI_BAR_WIDTH };
        appbar_sync(app, &win, dock, thickness);
    } else {
        appbar_remove(app);
        let (sw, sh) = screen_logical_size(app);
        let (x, y, w, h) = dock_rect(dock, sw, sh, full_span);
        apply_thin_popup_rect(&win, x, y, w, h);
    }
    save_mini_place(app, &win);
    let _ = win.emit("mini-dock", dock);
    Ok(dock)
}

fn set_full_span(app: &tauri::AppHandle, full_span: bool) -> Result<(), ApiError> {
    let win = app.get_webview_window("mini").ok_or("mini window is not open")?;
    let state = app.state::<AppState>();
    *state.mini_full_span.lock().unwrap() = full_span;
    let dock = *state.mini_dock.lock().unwrap();
    let reserve = *state.mini_reserve.lock().unwrap();
    if !reserve {
        let (sw, sh) = screen_logical_size(app);
        let scale = win.scale_factor().map_err(|e| ApiError::from(e.to_string()))?;
        let cur = win.inner_size().map_err(|e| ApiError::from(e.to_string()))?.to_logical::<f64>(scale);
        let (mut x, mut y, mut w, mut h) = dock_rect(dock, sw, sh, full_span);
        if dock.is_horizontal() {
            h = cur.height.clamp(MINI_MIN_H_HEIGHT, MINI_MAX_H_HEIGHT);
            if dock == Dock::Bottom {
                y = (sh - h).max(0.0);
            }
        } else {
            w = cur.width.clamp(MINI_MIN_WIDTH, MINI_MAX_WIDTH);
            if dock == Dock::Right {
                x = (sw - w).max(0.0);
            }
        }
        apply_thin_popup_rect(&win, x, y, w, h);
    }
    save_mini_place(app, &win);
    Ok(())
}

fn set_reserve_space(app: &tauri::AppHandle, reserve: bool) -> Result<(), ApiError> {
    let win = app.get_webview_window("mini").ok_or("mini window is not open")?;
    let state = app.state::<AppState>();
    *state.mini_reserve.lock().unwrap() = reserve;
    let dock = *state.mini_dock.lock().unwrap();
    let full_span = *state.mini_full_span.lock().unwrap();
    let scale = win.scale_factor().map_err(|e| ApiError::from(e.to_string()))?;
    let cur = win.inner_size().map_err(|e| ApiError::from(e.to_string()))?.to_logical::<f64>(scale);
    if reserve {
        let thickness = if dock.is_horizontal() { cur.height.clamp(MINI_MIN_H_HEIGHT, MINI_MAX_H_HEIGHT) } else { cur.width.clamp(MINI_MIN_WIDTH, MINI_MAX_WIDTH) };
        appbar_sync(app, &win, dock, thickness);
    } else {
        appbar_remove(app);
        let (sw, sh) = screen_logical_size(app);
        let (mut x, mut y, mut w, mut h) = dock_rect(dock, sw, sh, full_span);
        if dock.is_horizontal() {
            h = cur.height.clamp(MINI_MIN_H_HEIGHT, MINI_MAX_H_HEIGHT);
            if dock == Dock::Bottom { y = (sh - h).max(0.0); }
        } else {
            w = cur.width.clamp(MINI_MIN_WIDTH, MINI_MAX_WIDTH);
            if dock == Dock::Right { x = (sw - w).max(0.0); }
        }
        apply_thin_popup_rect(&win, x, y, w, h);
    }
    save_mini_place(app, &win);
    Ok(())
}

#[tauri::command]
fn get_mini_dock(state: State<'_, AppState>) -> Dock {
    *state.mini_dock.lock().unwrap()
}

#[tauri::command]
fn dock_mini(app: tauri::AppHandle, edge: String) -> Result<Dock, ApiError> {
    let dock = Dock::parse(&edge).ok_or("edge must be left, right, top or bottom")?;
    apply_dock(&app, dock)
}

/// Pops up a native OS right-click menu outside the thin mini bar so the user
/// can dock it to Left, Right, Top or Bottom, stretch full height/width, reserve
/// screen space (AppBar so maximized windows never overlap it), or open full views.
#[tauri::command]
fn show_mini_menu(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), ApiError> {
    let win = app.get_webview_window("mini").ok_or("mini window is not open")?;
    let cur = *state.mini_dock.lock().unwrap();
    let full_span = *state.mini_full_span.lock().unwrap();
    let reserve = *state.mini_reserve.lock().unwrap();
    let item = |id: &str, label: &str, checked: bool| CheckMenuItemBuilder::with_id(id, label).checked(checked).build(&app);
    let span_label = if cur.is_horizontal() { "Full Width" } else { "Full Height" };
    let mut builder = MenuBuilder::new(&app)
        .item(&item("dock-left", "Dock Left", cur == Dock::Left).map_err(|e| ApiError::from(e.to_string()))?)
        .item(&item("dock-right", "Dock Right", cur == Dock::Right).map_err(|e| ApiError::from(e.to_string()))?)
        .item(&item("dock-top", "Dock Top", cur == Dock::Top).map_err(|e| ApiError::from(e.to_string()))?)
        .item(&item("dock-bottom", "Dock Bottom", cur == Dock::Bottom).map_err(|e| ApiError::from(e.to_string()))?)
        .separator()
        .item(&item("mini-full-span", span_label, full_span || reserve).map_err(|e| ApiError::from(e.to_string()))?);
    #[cfg(windows)]
    {
        builder = builder.item(&item("mini-reserve-space", "Reserve Screen Space (No Overlap)", reserve).map_err(|e| ApiError::from(e.to_string()))?);
    }
    let menu = builder
        .separator()
        .text("mini-toggle-width", "Toggle Thin / Wide")
        .text("mini-open-storage", "Open Full Window")
        .text("mini-open-memory", "Open Memory & GPU")
        .text("mini-open-guide", "Open Field Guide (Wiki)")
        .separator()
        .text("mini-minimize", "Minimize to Taskbar")
        .build()
        .map_err(|e| ApiError::from(e.to_string()))?;
    win.popup_menu(&menu).map_err(|e| ApiError::from(e.to_string()))?;
    Ok(())
}

/// Programmatically resizes the borderless mini bar width without Win32
/// WS_OVERLAPPEDWINDOW, which otherwise clamps windows to SM_CXMIN (~132 px).
#[tauri::command]
fn set_mini_width(app: tauri::AppHandle, width: f64, anchor_right: bool) -> Result<f64, ApiError> {
    let win = app.get_webview_window("mini").ok_or("mini window is not open")?;
    let (sw, _) = screen_logical_size(&app);
    let state = app.state::<AppState>();
    let dock = *state.mini_dock.lock().unwrap();
    let reserve = *state.mini_reserve.lock().unwrap();
    let horiz = dock.is_horizontal();
    let scale = win.scale_factor().map_err(|e| ApiError::from(e.to_string()))?;
    let pos = win.outer_position().map_err(|e| ApiError::from(e.to_string()))?.to_logical::<f64>(scale);
    let size = win.inner_size().map_err(|e| ApiError::from(e.to_string()))?.to_logical::<f64>(scale);
    let (new_x, new_w) = resized_mini_span(pos.x, size.width, width, anchor_right, sw, horiz);
    if reserve && !horiz {
        appbar_sync(&app, &win, dock, new_w);
    } else {
        apply_thin_popup_rect(&win, new_x, pos.y, new_w, size.height);
    }
    save_mini_place(&app, &win);
    Ok(new_w)
}

/// Programmatically resizes the borderless mini bar height.
#[tauri::command]
fn set_mini_height(app: tauri::AppHandle, height: f64, anchor_bottom: bool) -> Result<f64, ApiError> {
    let win = app.get_webview_window("mini").ok_or("mini window is not open")?;
    let (_, sh) = screen_logical_size(&app);
    let state = app.state::<AppState>();
    let dock = *state.mini_dock.lock().unwrap();
    let reserve = *state.mini_reserve.lock().unwrap();
    let horiz = dock.is_horizontal();
    let scale = win.scale_factor().map_err(|e| ApiError::from(e.to_string()))?;
    let pos = win.outer_position().map_err(|e| ApiError::from(e.to_string()))?.to_logical::<f64>(scale);
    let size = win.inner_size().map_err(|e| ApiError::from(e.to_string()))?.to_logical::<f64>(scale);
    let (new_y, new_h) = resized_mini_height(pos.y, size.height, height, anchor_bottom, sh, horiz);
    if reserve && horiz {
        appbar_sync(&app, &win, dock, new_h);
    } else {
        apply_thin_popup_rect(&win, pos.x, new_y, size.width, new_h);
    }
    save_mini_place(&app, &win);
    Ok(new_h)
}

#[tauri::command]
fn expand_main(app: tauri::AppHandle, view: Option<String>) -> Result<(), ApiError> {
    appbar_remove(&app);
    if let Some(main) = app.get_webview_window("main") {
        let (sw, sh) = screen_logical_size(&app);
        if let (Ok(scale), Ok(size)) = (main.scale_factor(), main.outer_size()) {
            let cur = size.to_logical::<f64>(scale);
            let max_w = (sw - 24.0).max(640.0);
            let max_h = (sh - 24.0).max(480.0);
            if cur.width > max_w || cur.height > max_h {
                let _ = main.set_size(tauri::LogicalSize::new(cur.width.min(max_w), cur.height.min(max_h)));
                let _ = main.center();
            }
        }
        main.show().map_err(|e| ApiError::from(e.to_string()))?;
        let _ = main.unminimize();
        let _ = main.set_focus();
        if let Some(target) = view {
            let _ = main.emit("open-view", target);
        }
    }
    if let Some(mini) = app.get_webview_window("mini") {
        let _ = mini.hide();
    }
    Ok(())
}

/// Minimizes XTRUCTURE to the taskbar from the mini bar. The bar has no taskbar button
/// of its own, so the bar is hidden (releasing any reserved screen edge) and the main
/// window is shown minimized; clicking it on the taskbar brings the bar back
/// (see `restore_mini_on_focus`).
#[tauri::command]
fn minimize_mini(app: tauri::AppHandle) -> Result<(), ApiError> {
    let main = app.get_webview_window("main").ok_or("main window is missing")?;
    appbar_remove(&app);
    *app.state::<AppState>().mini_minimized.lock().unwrap() = true;
    if let Some(mini) = app.get_webview_window("mini") {
        let _ = mini.hide();
    }
    main.minimize().map_err(|e| ApiError::from(e.to_string()))?;
    main.show().map_err(|e| ApiError::from(e.to_string()))?;
    let _ = main.minimize();
    Ok(())
}

/// Whether a focus change on the main window should bring the mini bar back: only when
/// it gains focus (and is no longer minimized) while the bar is minimized to the taskbar.
fn restore_mini_on_focus(minimized: bool, focused: bool) -> bool {
    minimized && focused
}

/// Shows a file or folder in the system file manager.
#[tauri::command]
fn reveal(path: String) -> Result<(), ApiError> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(format!("{path} no longer exists").into());
    }
    #[cfg(windows)]
    let r = std::process::Command::new("explorer").arg(format!("/select,{}", p.display())).spawn();
    #[cfg(target_os = "macos")]
    let r = std::process::Command::new("open").arg("-R").arg(&p).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let r = std::process::Command::new("xdg-open").arg(if p.is_dir() { p.clone() } else { p.parent().unwrap_or(&p).to_path_buf() }).spawn();
    r.map(|_| ()).map_err(|e| ApiError::from(e.to_string()))
}

/// `xtructure --scan <path>`: scans without opening a window and prints the summary as JSON
/// (top 10, biggest files, types, ages), for scripts and quick checks.
fn cli_scan(args: &[String]) -> Option<i32> {
    let i = args.iter().position(|a| a == "--scan")?;
    let Some(path) = args.get(i + 1) else {
        eprintln!("usage: xtructure --scan <folder> [--cleanup]");
        return Some(2);
    };
    let root = PathBuf::from(path);
    if !root.is_dir() {
        eprintln!("{path} is not a folder");
        return Some(2);
    }
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 16);
    let result = scan::run(&root, threads, &scan::Progress::default());
    if args.iter().any(|a| a == "--cleanup") {
        // Read-only: lists what the cleanup advisor would offer; removes nothing.
        let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
        println!("{}", serde_json::to_string_pretty(&cleanup::find(home.as_deref(), Some(&result))).unwrap_or_default());
        return Some(0);
    }
    println!("{}", serde_json::to_string_pretty(&insights::summary(&result)).unwrap_or_default());
    Some(0)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if let Some(code) = cli_scan(&args) {
        std::process::exit(code);
    }
    if args.iter().any(|a| a == "--memory") {
        // Prints one memory sample as JSON (2 s apart from the first, for disk speed).
        let mut s = monitor::Sampler::new();
        s.sample(unix_now(), 0.0);
        std::thread::sleep(Duration::from_secs(2));
        println!("{}", serde_json::to_string_pretty(&s.sample(unix_now(), 2.0)).unwrap_or_default());
        std::process::exit(0);
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .manage(AppState::default())
        .setup(|app| {
            let state = app.state::<AppState>();
            let dir = app.path().app_data_dir().ok();
            *state.data_dir.lock().unwrap() = dir.clone();
            start_memory_sampler(app.handle().clone(), state.memory.clone(), dir.map(|d| monitor::history_file(&d)));
            // XTRUCTURE starts as the mini bar; the main window (hidden in
            // tauri.conf.json) appears with Expand, or if the bar cannot open.
            if let Some(main) = app.get_webview_window("main") {
                let (handle, win) = (app.handle().clone(), main.clone());
                main.on_window_event(move |e| {
                    if let tauri::WindowEvent::Focused(focused) = e {
                        let still_minimized = win.is_minimized().unwrap_or(false);
                        let state = handle.state::<AppState>();
                        let mut minimized = state.mini_minimized.lock().unwrap();
                        if restore_mini_on_focus(*minimized, *focused && !still_minimized) {
                            *minimized = false;
                            let h = handle.clone();
                            tauri::async_runtime::spawn(async move { let _ = open_mini(h).await; });
                        }
                    }
                });
            }
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                if open_mini(handle.clone()).await.is_err() {
                    if let Some(main) = handle.get_webview_window("main") {
                        let _ = main.show();
                    }
                }
            });
            Ok(())
        })
        .on_menu_event(|app, event| {
            match event.id().as_ref() {
                "dock-left" => { let _ = apply_dock(app, Dock::Left); }
                "dock-right" => { let _ = apply_dock(app, Dock::Right); }
                "dock-top" => { let _ = apply_dock(app, Dock::Top); }
                "dock-bottom" => { let _ = apply_dock(app, Dock::Bottom); }
                "mini-full-span" => {
                    let cur = *app.state::<AppState>().mini_full_span.lock().unwrap();
                    let _ = set_full_span(app, !cur);
                }
                "mini-reserve-space" => {
                    let cur = *app.state::<AppState>().mini_reserve.lock().unwrap();
                    let _ = set_reserve_space(app, !cur);
                }
                "mini-toggle-width" => {
                    if let Some(win) = app.get_webview_window("mini") {
                        let dock = *app.state::<AppState>().mini_dock.lock().unwrap();
                        if !dock.is_horizontal() {
                            let cur_w = win.inner_size().ok().zip(win.scale_factor().ok()).map(|(s, sf)| s.to_logical::<f64>(sf).width).unwrap_or(MINI_BAR_WIDTH);
                            let target = if cur_w >= 90.0 { MINI_BAR_WIDTH } else { MINI_WIDE_WIDTH };
                            let _ = set_mini_width(app.clone(), target, dock == Dock::Right);
                        }
                    }
                }
                "mini-open-storage" => { let _ = expand_main(app.clone(), Some("storage".into())); }
                "mini-open-memory" => { let _ = expand_main(app.clone(), Some("memory".into())); }
                "mini-open-guide" => { let _ = expand_main(app.clone(), Some("guide".into())); }
                "mini-minimize" => { let _ = minimize_mini(app.clone()); }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![list_volumes, home_folder, peek_folder, cached_scans, start_scan, cancel_scan, scan_summary, scan_growth, search_scan, folder, city, find_cleanup, find_advisories, clean, memory_now, memory_history, memory_alerts, unload_model, rescan, open_mini, get_mini_dock, dock_mini, show_mini_menu, set_mini_width, set_mini_height, expand_main, minimize_mini, reveal])
        .build(tauri::generate_context!())
        .expect("error while building XTRUCTURE")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }) {
                appbar_remove(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{clamp_place, dock_rect, mini_bar_rect, restore_mini_on_focus, resized_mini_height, resized_mini_span, restore_place, Dock, MiniPlace, MINI_BAR_HEIGHT, MINI_BAR_WIDTH, MINI_MAX_WIDTH, MINI_MIN_WIDTH, MINI_PLACE_VERSION};

    #[test]
    fn the_mini_bar_is_a_thin_tall_column_on_the_right() {
        let (x, y, w, h) = mini_bar_rect(1920.0, 1080.0);
        assert_eq!(w, 20.0, "ultra-thin micro-strip, whatever the screen");
        assert_eq!(x, 1920.0 - 20.0, "flush with the right edge");
        assert_eq!(h, 907.0, "84 % of 1080");
        assert_eq!(y, 87.0, "centred vertically");
        assert_eq!(mini_bar_rect(3840.0, 2160.0).2, 20.0);
    }

    #[test]
    fn docking_places_the_bar_flush_with_each_screen_edge() {
        assert_eq!(dock_rect(Dock::Left, 1920.0, 1080.0, false).0, 0.0);
        assert_eq!(dock_rect(Dock::Right, 1920.0, 1080.0, false).0, 1920.0 - MINI_BAR_WIDTH);
        assert_eq!(dock_rect(Dock::Right, 1920.0, 1080.0, true), (1920.0 - MINI_BAR_WIDTH, 0.0, MINI_BAR_WIDTH, 1080.0), "full height stretches edge-to-edge");
        let (tx, ty, tw, th) = dock_rect(Dock::Top, 1920.0, 1080.0, false);
        assert_eq!((ty, th), (0.0, MINI_BAR_HEIGHT));
        assert!(tx > 0.0 && tx + tw < 1920.0);
        assert_eq!(dock_rect(Dock::Top, 1920.0, 1080.0, true), (0.0, 0.0, 1920.0, MINI_BAR_HEIGHT), "full width spans entire top");
        let (_, by, _, bh) = dock_rect(Dock::Bottom, 1920.0, 1080.0, false);
        assert_eq!((by, bh), (1080.0 - MINI_BAR_HEIGHT, MINI_BAR_HEIGHT));
    }

    #[test]
    fn a_saved_place_is_kept_on_screen_and_within_limits() {
        let p = |x, y, w, h| MiniPlace { x, y, w, h, dock: Dock::Right, full_span: false, reserve_space: false, v: MINI_PLACE_VERSION };
        assert_eq!(clamp_place(p(100.0, 50.0, 120.0, 600.0), 1920.0, 1080.0), p(100.0, 50.0, 120.0, 600.0), "a fine place is kept");
        assert_eq!(clamp_place(p(3000.0, 900.0, 20.0, 600.0), 1920.0, 1080.0), p(1900.0, 480.0, 20.0, 600.0), "pulled back from a bigger old screen");
        assert_eq!(clamp_place(p(0.0, 0.0, 5.0, 50.0), 1920.0, 1080.0).w, MINI_MIN_WIDTH);
        assert_eq!(clamp_place(p(0.0, 0.0, 999.0, 50.0), 1920.0, 1080.0), p(0.0, 0.0, MINI_MAX_WIDTH, 240.0));
    }

    #[test]
    fn old_thickframe_saved_places_reset_to_the_thin_default() {
        let old = MiniPlace { x: 1784.0, y: 151.0, w: 136.0, h: 778.0, dock: Dock::Right, full_span: false, reserve_space: false, v: 0 };
        let restored = restore_place(Some(old), 1920.0, 1080.0);
        assert_eq!(restored.w, MINI_BAR_WIDTH);
        assert_eq!(restored.x, 1920.0 - MINI_BAR_WIDTH);
        assert_eq!(restored.v, MINI_PLACE_VERSION);
        let current = MiniPlace { x: 1772.0, y: 100.0, w: 148.0, h: 700.0, dock: Dock::Right, full_span: true, reserve_space: true, v: MINI_PLACE_VERSION };
        assert_eq!(restore_place(Some(current), 1920.0, 1080.0), current);
    }

    #[test]
    fn resizing_from_either_edge_anchors_the_opposite_side() {
        assert_eq!(resized_mini_span(1900.0, 20.0, 148.0, true, 1920.0, false), (1772.0, 148.0), "dragging left edge widens leftwards");
        assert_eq!(resized_mini_span(1772.0, 148.0, 10.0, true, 1920.0, false), (1904.0, MINI_MIN_WIDTH), "clamped to min width");
        assert_eq!(resized_mini_span(40.0, 20.0, 120.0, false, 1920.0, false), (40.0, 120.0), "dragging right edge keeps left edge");
        assert_eq!(resized_mini_height(100.0, 500.0, 560.0, true, 672.0, false), (40.0, 560.0), "dragging top edge grows upwards");
        assert_eq!(resized_mini_height(50.0, 500.0, 620.0, false, 672.0, false), (50.0, 620.0), "dragging bottom edge keeps top edge");
    }

    #[test]
    fn only_restoring_a_minimized_bar_reopens_it() {
        assert!(restore_mini_on_focus(true, true), "clicking XTRUCTURE on the taskbar brings the bar back");
        assert!(!restore_mini_on_focus(true, false), "losing focus while minimized changes nothing");
        assert!(!restore_mini_on_focus(false, true), "the full window opened normally stays open");
    }

}
