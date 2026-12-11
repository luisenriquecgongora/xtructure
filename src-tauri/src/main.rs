#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! XTRUCTURE desktop backend: Tauri commands over the scanner (scan.rs) and the
//! views built from a finished scan (insights.rs). Everything here only reads the
//! disk; nothing is deleted or moved.

mod cleanup;
mod insights;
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

/// Size and place of the mini bar: a thin, tall column on the right edge of the
/// screen, about 4.5 % of its width (76 to 96 px) and 72 % of its height, centred
/// vertically so it clears the taskbar. Logical pixels: (x, y, width, height).
pub fn mini_bar_rect(screen_w: f64, screen_h: f64) -> (f64, f64, f64, f64) {
    let w = (screen_w * 0.045).round().clamp(76.0, 96.0);
    let h = (screen_h * 0.72).round();
    (screen_w - w, ((screen_h - h) / 2.0).round(), w, h)
}

/// Shows the mini bar (always on top, no frame) and hides the main window.
/// Async on purpose: building a window inside a synchronous command deadlocks on
/// Windows (the window appears but its page never loads and the command never returns).
#[tauri::command]
async fn open_mini(app: tauri::AppHandle) -> Result<(), ApiError> {
    let mini = match app.get_webview_window("mini") {
        Some(w) => w,
        None => {
            let (sw, sh) = app
                .primary_monitor()
                .ok()
                .flatten()
                .map(|m| {
                    let s = m.size().to_logical::<f64>(m.scale_factor());
                    (s.width, s.height)
                })
                .unwrap_or((1920.0, 1080.0));
            let (x, y, w, h) = mini_bar_rect(sw, sh);
            tauri::WebviewWindowBuilder::new(&app, "mini", tauri::WebviewUrl::App("index.html".into()))
                .title("XTRUCTURE mini")
                .inner_size(w, h)
                .position(x, y)
                .decorations(false)
                .resizable(false)
                .skip_taskbar(true)
                .always_on_top(true)
                .build()
                .map_err(|e| ApiError::from(e.to_string()))?
        }
    };
    mini.show().map_err(|e| ApiError::from(e.to_string()))?;
    let _ = mini.set_focus();
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }
    Ok(())
}

/// Brings the full window back and hides the mini one.
#[tauri::command]
fn expand_main(app: tauri::AppHandle) -> Result<(), ApiError> {
    if let Some(main) = app.get_webview_window("main") {
        main.show().map_err(|e| ApiError::from(e.to_string()))?;
        let _ = main.unminimize();
        let _ = main.set_focus();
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
    tauri::Builder::default()
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![list_volumes, home_folder, start_scan, cancel_scan, scan_summary, folder, city, find_cleanup, clean, rescan, open_mini, expand_main, reveal])
        .run(tauri::generate_context!())
        .expect("error while running XTRUCTURE");
}

#[cfg(test)]
mod tests {
    use super::mini_bar_rect;

    #[test]
    fn the_mini_bar_is_a_thin_tall_column_on_the_right() {
        let (x, y, w, h) = mini_bar_rect(1920.0, 1080.0);
        assert_eq!(w, 86.0, "4.5 % of 1920");
        assert_eq!(x, 1920.0 - 86.0, "flush with the right edge");
        assert_eq!(h, 778.0, "72 % of 1080");
        assert_eq!(y, 151.0, "centred vertically");
        let (_, _, w, _) = mini_bar_rect(800.0, 600.0);
        assert_eq!(w, 76.0, "never thinner than 76 px");
        let (_, _, w, _) = mini_bar_rect(3840.0, 2160.0);
        assert_eq!(w, 96.0, "never wider than 96 px");
    }
}
