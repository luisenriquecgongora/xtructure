#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! XTRUCTURE desktop backend: Tauri commands over the scanner (scan.rs) and the
//! views built from a finished scan (insights.rs). Everything here only reads the
//! disk; nothing is deleted or moved.

mod cleanup;
mod insights;
mod monitor;
mod scan;

use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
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
    progress: Mutex<Option<Arc<scan::Progress>>>,
    /// Folder of the last scan started, for Rescan in the mini window.
    last_root: Mutex<Option<String>>,
    /// Paths the cleanup advisor last offered: the only ones `clean` will move.
    offered: Arc<Mutex<Vec<String>>>,
    /// Live memory samples, the last hour, and alerts (filled by the sampler thread).
    memory: Arc<Mutex<monitor::Monitor>>,
    /// Folder of the 7-day memory history file.
    data_dir: Mutex<Option<PathBuf>>,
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
#[tauri::command]
fn list_volumes() -> Vec<Volume> {
    let Ok(disks) = sysinfo::Disks::new_with_refreshed_list() else { return vec![] };
    let mut out: Vec<Volume> = disks
        .iter()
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

/// The user's home folder, the default place to scan without admin rights.
#[tauri::command]
fn home_folder() -> Option<String> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(|p| PathBuf::from(p).to_string_lossy().into_owned())
}

/// Starts scanning `path` in the background. Progress arrives as `scan-progress`
/// events; `scan-done` carries the summary (or `scan-error`).
#[tauri::command]
fn start_scan(app: tauri::AppHandle, state: State<'_, AppState>, path: String) -> Result<(), ApiError> {
    let root = PathBuf::from(&path);
    if !root.is_dir() {
        return Err(format!("{path} is not a folder").into());
    }
    *state.last_root.lock().unwrap() = Some(path.clone());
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
        let result = scan::run(&root, threads, &progress);
        let state = app.state::<AppState>();
        // A newer scan may have started meanwhile; only the current one is kept.
        let current = state.progress.lock().unwrap().as_ref().map(|p| Arc::ptr_eq(p, &progress)).unwrap_or(false);
        if !current {
            return;
        }
        let summary = insights::summary(&result);
        *state.scan.lock().unwrap() = Some(Arc::new(result));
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

/// Scans the last scanned folder again.
#[tauri::command]
fn rescan(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), ApiError> {
    let root = state.last_root.lock().unwrap().clone().ok_or("nothing scanned yet")?;
    start_scan(app, state, root)
}

/// Default width of the mini bar: as thin as its content allows. Without Win32
/// WS_THICKFRAME (resizable=false), Windows lets a borderless window go below
/// SM_CXMINTRACK (136 px) down to 28-34 px; width changes happen via resize_mini.
pub const MINI_BAR_WIDTH: f64 = 34.0;
pub const MINI_MIN_WIDTH: f64 = 28.0;
pub const MINI_MAX_WIDTH: f64 = 240.0;
pub const MINI_WIDE_WIDTH: f64 = 148.0;
const MINI_MIN_HEIGHT: f64 = 240.0;
/// Bumped so old clamped or short mini.json files reset to the fitted 34 px default.
pub const MINI_PLACE_VERSION: u8 = 4;

/// Size and place of the mini bar the first time: a thin, tall column on the right
/// edge of the work area, MINI_BAR_WIDTH wide and 84 % of the work-area height,
/// centred vertically so it stays completely on-screen and clears the taskbar.
/// Logical pixels: (x, y, width, height).
pub fn mini_bar_rect(screen_w: f64, screen_h: f64) -> (f64, f64, f64, f64) {
    let w = MINI_BAR_WIDTH.min(screen_w);
    let h = (screen_h * 0.84).round().clamp(MINI_MIN_HEIGHT.min(screen_h), screen_h);
    (screen_w - w, ((screen_h - h) / 2.0).round(), w, h)
}

/// Where the user last left the mini bar (logical pixels), saved in mini.json.
#[derive(Serialize, serde::Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct MiniPlace {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    #[serde(default)]
    pub v: u8,
}

/// Keeps a saved place usable on the current screen: width and height within
/// limits, and the whole bar on screen (screens change between sessions).
pub fn clamp_place(p: MiniPlace, screen_w: f64, screen_h: f64) -> MiniPlace {
    let w = p.w.clamp(MINI_MIN_WIDTH, MINI_MAX_WIDTH.min(screen_w));
    let h = p.h.clamp(MINI_MIN_HEIGHT.min(screen_h), screen_h);
    MiniPlace { x: p.x.clamp(0.0, screen_w - w), y: p.y.clamp(0.0, screen_h - h), w, h, v: MINI_PLACE_VERSION }
}

/// Restores a saved mini bar placement, or falls back to the thin right-edge default
/// when none exists or when it came from an older WS_THICKFRAME version (clamped to 136 px).
pub fn restore_place(saved: Option<MiniPlace>, screen_w: f64, screen_h: f64) -> MiniPlace {
    match saved {
        Some(p) if p.v >= MINI_PLACE_VERSION => clamp_place(p, screen_w, screen_h),
        _ => {
            let (x, y, w, h) = mini_bar_rect(screen_w, screen_h);
            MiniPlace { x, y, w, h, v: MINI_PLACE_VERSION }
        }
    }
}

/// Computes the new (x, width) when resizing horizontally from either edge.
pub fn resized_mini_span(x: f64, old_w: f64, target_w: f64, anchor_right: bool, screen_w: f64) -> (f64, f64) {
    let w = target_w.clamp(MINI_MIN_WIDTH, MINI_MAX_WIDTH.min(screen_w)).round();
    let new_x = if anchor_right { x + old_w - w } else { x };
    (new_x.clamp(0.0, (screen_w - w).max(0.0)).round(), w)
}

/// Computes the new (y, height) when resizing vertically from the top or bottom edge.
pub fn resized_mini_height(y: f64, old_h: f64, target_h: f64, anchor_bottom: bool, screen_h: f64) -> (f64, f64) {
    let h = target_h.clamp(MINI_MIN_HEIGHT.min(screen_h), screen_h).round();
    let new_y = if anchor_bottom { y + old_h - h } else { y };
    (new_y.clamp(0.0, (screen_h - h).max(0.0)).round(), h)
}

fn mini_file(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("mini.json"))
}

fn save_mini_place(app: &tauri::AppHandle, win: &tauri::WebviewWindow) {
    let (Ok(pos), Ok(size), Ok(scale)) = (win.outer_position(), win.inner_size(), win.scale_factor()) else { return };
    let (pos, size) = (pos.to_logical::<f64>(scale), size.to_logical::<f64>(scale));
    if let Some(f) = mini_file(app) {
        if let Some(dir) = f.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let place = MiniPlace { x: pos.x, y: pos.y, w: size.width, h: size.height, v: MINI_PLACE_VERSION };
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
            // Remember where the user drags it.
            let (app2, win2) = (app.clone(), win.clone());
            win.on_window_event(move |e| {
                if matches!(e, tauri::WindowEvent::Moved(_)) {
                    save_mini_place(&app2, &win2);
                }
            });
            win
        }
    };
    mini.show().map_err(|e| ApiError::from(e.to_string()))?;
    let _ = mini.set_focus();
    apply_thin_popup_rect(&mini, place.x, place.y, place.w, place.h);
    save_mini_place(&app, &mini);
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }
    Ok(())
}

/// Programmatically resizes the borderless mini bar width (28..=240 px) without
/// Win32 WS_OVERLAPPEDWINDOW, which otherwise clamps windows to SM_CXMIN (~132 px).
#[tauri::command]
fn set_mini_width(app: tauri::AppHandle, width: f64, anchor_right: bool) -> Result<f64, ApiError> {
    let win = app.get_webview_window("mini").ok_or("mini window is not open")?;
    let (sw, _) = screen_logical_size(&app);
    let scale = win.scale_factor().map_err(|e| ApiError::from(e.to_string()))?;
    let pos = win.outer_position().map_err(|e| ApiError::from(e.to_string()))?.to_logical::<f64>(scale);
    let size = win.inner_size().map_err(|e| ApiError::from(e.to_string()))?.to_logical::<f64>(scale);
    let (new_x, new_w) = resized_mini_span(pos.x, size.width, width, anchor_right, sw);
    apply_thin_popup_rect(&win, new_x, pos.y, new_w, size.height);
    save_mini_place(&app, &win);
    Ok(new_w)
}

/// Programmatically resizes the borderless mini bar height (240..=work_h px).
#[tauri::command]
fn set_mini_height(app: tauri::AppHandle, height: f64, anchor_bottom: bool) -> Result<f64, ApiError> {
    let win = app.get_webview_window("mini").ok_or("mini window is not open")?;
    let (_, sh) = screen_logical_size(&app);
    let scale = win.scale_factor().map_err(|e| ApiError::from(e.to_string()))?;
    let pos = win.outer_position().map_err(|e| ApiError::from(e.to_string()))?.to_logical::<f64>(scale);
    let size = win.inner_size().map_err(|e| ApiError::from(e.to_string()))?.to_logical::<f64>(scale);
    let (new_y, new_h) = resized_mini_height(pos.y, size.height, height, anchor_bottom, sh);
    apply_thin_popup_rect(&win, pos.x, new_y, size.width, new_h);
    save_mini_place(&app, &win);
    Ok(new_h)
}

#[tauri::command]
fn expand_main(app: tauri::AppHandle, view: Option<String>) -> Result<(), ApiError> {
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
        .invoke_handler(tauri::generate_handler![list_volumes, home_folder, start_scan, cancel_scan, scan_summary, folder, city, find_cleanup, clean, memory_now, memory_history, memory_alerts, unload_model, rescan, open_mini, set_mini_width, set_mini_height, expand_main, reveal])
        .run(tauri::generate_context!())
        .expect("error while running XTRUCTURE");
}

#[cfg(test)]
mod tests {
    use super::{clamp_place, mini_bar_rect, resized_mini_height, resized_mini_span, restore_place, MiniPlace, MINI_BAR_WIDTH, MINI_MAX_WIDTH, MINI_MIN_WIDTH, MINI_PLACE_VERSION};

    #[test]
    fn the_mini_bar_is_a_thin_tall_column_on_the_right() {
        let (x, y, w, h) = mini_bar_rect(1920.0, 1080.0);
        assert_eq!(w, 34.0, "as thin as its content, whatever the screen");
        assert_eq!(x, 1920.0 - 34.0, "flush with the right edge");
        assert_eq!(h, 907.0, "84 % of 1080");
        assert_eq!(y, 87.0, "centred vertically");
        assert_eq!(mini_bar_rect(3840.0, 2160.0).2, 34.0);
    }

    #[test]
    fn a_saved_place_is_kept_on_screen_and_within_limits() {
        let p = |x, y, w, h| MiniPlace { x, y, w, h, v: MINI_PLACE_VERSION };
        assert_eq!(clamp_place(p(100.0, 50.0, 120.0, 600.0), 1920.0, 1080.0), p(100.0, 50.0, 120.0, 600.0), "a fine place is kept");
        assert_eq!(clamp_place(p(3000.0, 900.0, 34.0, 600.0), 1920.0, 1080.0), p(1886.0, 480.0, 34.0, 600.0), "pulled back from a bigger old screen");
        assert_eq!(clamp_place(p(0.0, 0.0, 5.0, 50.0), 1920.0, 1080.0).w, MINI_MIN_WIDTH);
        assert_eq!(clamp_place(p(0.0, 0.0, 999.0, 50.0), 1920.0, 1080.0), p(0.0, 0.0, MINI_MAX_WIDTH, 240.0));
    }

    #[test]
    fn old_thickframe_saved_places_reset_to_the_thin_default() {
        let old = MiniPlace { x: 1784.0, y: 151.0, w: 136.0, h: 778.0, v: 0 };
        let restored = restore_place(Some(old), 1920.0, 1080.0);
        assert_eq!(restored.w, MINI_BAR_WIDTH);
        assert_eq!(restored.x, 1920.0 - MINI_BAR_WIDTH);
        assert_eq!(restored.v, MINI_PLACE_VERSION);
        let current = MiniPlace { x: 1772.0, y: 100.0, w: 148.0, h: 700.0, v: MINI_PLACE_VERSION };
        assert_eq!(restore_place(Some(current), 1920.0, 1080.0), current);
    }

    #[test]
    fn resizing_from_either_edge_anchors_the_opposite_side() {
        assert_eq!(resized_mini_span(1886.0, 34.0, 148.0, true, 1920.0), (1772.0, 148.0), "dragging left edge widens leftwards");
        assert_eq!(resized_mini_span(1772.0, 148.0, 10.0, true, 1920.0), (1892.0, MINI_MIN_WIDTH), "clamped to min width");
        assert_eq!(resized_mini_span(40.0, 34.0, 120.0, false, 1920.0), (40.0, 120.0), "dragging right edge keeps left edge");
        assert_eq!(resized_mini_height(100.0, 500.0, 560.0, true, 672.0), (40.0, 560.0), "dragging top edge grows upwards");
        assert_eq!(resized_mini_height(50.0, 500.0, 620.0, false, 672.0), (50.0, 620.0), "dragging bottom edge keeps top edge");
    }

}
