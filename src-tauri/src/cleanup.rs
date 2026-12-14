// Cleanup advisor: finds space that comes back on its own when deleted (package
// manager caches, temp files, build output of projects) and moves only the items
// the user ticked to the Recycle Bin. Never deletes permanently: an item Windows
// cannot recycle is skipped and reported (trash uses FOF_NO_UI + FOF_ALLOWUNDO).
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::scan::Scan;

/// Smaller project folders are not worth listing.
pub const MIN_ARTIFACT: u64 = 50 * 1024 * 1024;
/// A project folder untouched this long is marked "not used lately".
pub const STALE_DAYS: i64 = 30;
/// Temp items changed this recently may belong to a running program: left alone.
pub const TEMP_GRACE_SECS: u64 = 24 * 3600;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    /// Stable key for the UI: the first path.
    pub id: String,
    /// "cache", "temp" or "project".
    pub group: &'static str,
    pub label: String,
    /// What is moved to the Recycle Bin (one folder, or each item of Temp).
    pub paths: Vec<String>,
    pub size: u64,
    /// Why this is safe to remove.
    pub why: String,
    /// How the space gets used again if needed.
    pub comes_back: String,
    /// Newest change inside, seconds since 1970 (0 = unknown).
    pub newest: i64,
    /// Not changed for STALE_DAYS.
    pub stale: bool,
    /// Something the user should know before removing it (e.g. an app runs from here).
    pub warning: Option<String>,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CleanResult {
    pub moved: Vec<String>,
    pub freed: u64,
    pub failed: Vec<(String, String)>,
}

fn now_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Size and newest change of a folder, without following links.
pub fn measure(path: &Path) -> (u64, i64) {
    let mut size = 0u64;
    let mut newest = 0i64;
    let mut stack = vec![path.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                stack.push(e.path());
            } else if let Ok(m) = e.metadata() {
                size += m.len();
                if let Ok(t) = m.modified().and_then(|t| t.duration_since(UNIX_EPOCH).map_err(std::io::Error::other)) {
                    newest = newest.max(t.as_secs() as i64);
                }
            }
        }
    }
    (size, newest)
}

/// Known caches under the home folder: (label, relative path, why, comes back, optional warning).
pub fn known_caches() -> Vec<(&'static str, &'static str, &'static str, &'static str, Option<&'static str>)> {
    if cfg!(windows) {
        vec![
            ("npm cache", r"AppData\Local\npm-cache", "Copies of packages npm already downloaded.", "npm downloads a package again the next time a project needs it.", None),
            ("pnpm store", r"AppData\Local\pnpm\store", "Global content-addressed package store used by pnpm.", "pnpm re-downloads packages on the next install.", None),
            ("Yarn cache", r"AppData\Local\Yarn\Cache", "Copies of packages Yarn already downloaded.", "Yarn downloads a package again the next time a project needs it.", None),
            ("uv cache", r"AppData\Local\uv\cache", "Python packages uv already downloaded.", "uv downloads them again when needed.", None),
            ("pip cache", r"AppData\Local\pip\cache", "Python packages pip already downloaded.", "pip downloads them again when needed.", None),
            ("Cargo download cache", r".cargo\registry\cache", "Rust crate archives already unpacked elsewhere.", "Cargo downloads a crate again when a build needs it.", None),
            ("NuGet package cache", r".nuget\packages", "Cached .NET NuGet packages.", "dotnet restore downloads packages again when needed.", None),
            ("Gradle cache", r".gradle\caches", "Cached Java/Android Gradle dependencies.", "Gradle re-downloads dependencies on the next build.", None),
            ("PyTorch cache", r".cache\torch", "Downloaded PyTorch weights and compiled kernels.", "PyTorch downloads weights again the next time a script needs them.", None),
            ("Hugging Face models", r".cache\huggingface", "AI models downloaded by Python tools.", "A model downloads again the next time it is used (can be large and slow).", None),
            ("Ollama models on disk", r".ollama\models", "Local LLM weight files stored by Ollama.", "Pull any model again with `ollama pull <model>`.", Some("Removes all downloaded Ollama models at once. Prefer `ollama rm <model>` in a terminal to remove just one.")),
            ("CapCut cache", r"AppData\Local\CapCut\User Data\Cache", "Preview and render files. Your CapCut projects are elsewhere.", "CapCut rebuilds previews when you open a project.", None),
        ]
    } else {
        vec![
            ("npm cache", ".npm/_cacache", "Copies of packages npm already downloaded.", "npm downloads a package again when needed.", None),
            ("pnpm store", "Library/pnpm/store", "Global content-addressed package store used by pnpm.", "pnpm re-downloads packages on the next install.", None),
            ("Yarn cache", "Library/Caches/Yarn", "Copies of packages Yarn already downloaded.", "Yarn downloads a package again when needed.", None),
            ("Homebrew cache", "Library/Caches/Homebrew", "Downloaded Homebrew bottles and formula archives.", "Homebrew downloads bottles again if you reinstall a package.", None),
            ("Xcode DerivedData", "Library/Developer/Xcode/DerivedData", "Compiled build products and indexes generated by Xcode.", "Xcode rebuilds them the next time you open a project.", None),
            ("uv cache", ".cache/uv", "Python packages uv already downloaded.", "uv downloads them again when needed.", None),
            ("pip cache", "Library/Caches/pip", "Python packages pip already downloaded.", "pip downloads them again when needed.", None),
            ("Cargo download cache", ".cargo/registry/cache", "Rust crate archives already unpacked elsewhere.", "Cargo downloads a crate again when needed.", None),
            ("PyTorch cache", ".cache/torch", "Downloaded PyTorch weights and compiled kernels.", "PyTorch downloads weights again when needed.", None),
            ("Hugging Face models", ".cache/huggingface", "AI models downloaded by Python tools.", "A model downloads again the next time it is used.", None),
            ("Ollama models on disk", ".ollama/models", "Local LLM weight files stored by Ollama.", "Pull any model again with `ollama pull <model>`.", Some("Removes all downloaded Ollama models at once. Prefer `ollama rm <model>` to remove just one.")),
        ]
    }
}

fn cache_candidates(home: &Path, now: i64) -> Vec<Candidate> {
    known_caches()
        .into_iter()
        .filter_map(|(label, rel, why, back, warning)| {
            let p = home.join(rel);
            if !p.is_dir() {
                return None;
            }
            let (size, newest) = measure(&p);
            (size > 0).then(|| Candidate {
                id: p.to_string_lossy().into(),
                group: "cache",
                label: label.into(),
                paths: vec![p.to_string_lossy().into()],
                size,
                why: why.into(),
                comes_back: back.into(),
                newest,
                stale: newest > 0 && now - newest > STALE_DAYS * 86400,
                warning: warning.map(Into::into),
            })
        })
        .collect()
}

/// Items in the temp folder that are safe to move: older than a day, and never
/// another tool's working folder that is known to be in use (Claude's).
pub fn temp_items(temp: &Path, now: SystemTime) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(temp) else { return vec![] };
    rd.flatten()
        .filter(|e| !e.file_name().to_string_lossy().eq_ignore_ascii_case("claude"))
        .filter(|e| {
            e.metadata()
                .and_then(|m| m.modified())
                .map(|t| now.duration_since(t).unwrap_or(Duration::ZERO) > Duration::from_secs(TEMP_GRACE_SECS))
                .unwrap_or(false)
        })
        .map(|e| e.path())
        .collect()
}

fn temp_candidate(now: i64) -> Option<Candidate> {
    let temp = std::env::temp_dir();
    let items = temp_items(&temp, SystemTime::now());
    let mut size = 0;
    let mut newest = 0;
    for p in &items {
        let (s, n) = if p.is_dir() { measure(p) } else {
            let m = std::fs::metadata(p).ok();
            (m.as_ref().map(|m| m.len()).unwrap_or(0), 0)
        };
        size += s;
        newest = newest.max(n);
    }
    (size > 0).then(|| Candidate {
        id: temp.to_string_lossy().into(),
        group: "temp",
        label: format!("Temp files ({} items older than a day)", items.len()),
        paths: items.iter().map(|p| p.to_string_lossy().into()).collect(),
        size,
        why: "Leftovers from installers and apps. Items changed in the last day are left alone.".into(),
        comes_back: "Apps make new temp files as they need them.".into(),
        newest,
        stale: newest > 0 && now - newest > STALE_DAYS * 86400,
        warning: None,
    })
}

/// If a folder is build output that a project can make again, says what kind.
/// `has` tells whether a file exists next to the folder (or, for .venv, inside it).
pub fn artifact_kind(name: &str, has: impl Fn(&str) -> bool) -> Option<(&'static str, &'static str)> {
    match name {
        "node_modules" if has("../package.json") => Some(("node_modules", "Run npm install (or yarn / pnpm install) in the project.")),
        "target" if has("../Cargo.toml") => Some(("Rust build output", "The next cargo build makes it again (a full build takes a while).")),
        ".venv" | "venv" if has("pyvenv.cfg") => Some(("Python virtual environment", "Create it again and reinstall the requirements.")),
        ".next" if has("../package.json") => Some(("Next.js build output", "The next build or dev run makes it again.")),
        _ => None,
    }
}

/// Short project name: the parent folder, plus its parent when the parent is a
/// generic name like src-tauri or frontend (so "jefecito/src-tauri").
pub fn project_name(artifact: &Path) -> String {
    let parent = artifact.parent();
    let name = |p: Option<&Path>| p.and_then(|p| p.file_name()).map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let own = name(parent);
    let generic = ["src-tauri", "frontend", "backend", "web", "app", "client", "server", "api", "ui"];
    if generic.contains(&own.to_ascii_lowercase().as_str()) {
        format!("{}/{own}", name(parent.and_then(|p| p.parent())))
    } else {
        own
    }
}

/// Programs built into a Rust target folder (target/release/*.exe, target/debug/*.exe).
/// If one of them is an app the user runs, removing the folder removes that app.
pub fn built_apps(target: &Path) -> Vec<String> {
    let mut apps = Vec::new();
    for sub in ["release", "debug"] {
        let Ok(rd) = std::fs::read_dir(target.join(sub)) else { continue };
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if n.to_ascii_lowercase().ends_with(".exe") && !apps.contains(&n) {
                apps.push(n);
            }
        }
    }
    apps
}

/// Build output found in a scan, biggest first. Nested ones (node_modules inside
/// node_modules) are not listed apart: the outer one already contains them.
pub fn artifact_candidates(scan: &Scan, min: u64, now: i64, has: impl Fn(&Path) -> bool) -> Vec<Candidate> {
    let mut out = Vec::new();
    let mut stack = vec![0u32];
    while let Some(id) = stack.pop() {
        let n = &scan.nodes[id as usize];
        if id != 0 {
            let path = scan.path_of(id);
            let kind = artifact_kind(&n.name, |rel| {
                let p = match rel.strip_prefix("../") {
                    Some(r) => path.parent().map(|d| d.join(r)),
                    None => Some(path.join(rel)),
                };
                p.map(|p| has(&p)).unwrap_or(false)
            });
            if let Some((label, back)) = kind {
                if n.total >= min {
                    let project = project_name(&path);
                    let apps = if n.name == "target" { built_apps(&path) } else { vec![] };
                    let warning = (!apps.is_empty()).then(|| format!(
                        "Contains built programs ({}). If you run one of them from here, it stops working until you build it again.",
                        apps.join(", ")
                    ));
                    let stale = n.newest > 0 && now - n.newest > STALE_DAYS * 86400;
                    out.push(Candidate {
                        id: path.to_string_lossy().into(),
                        group: "project",
                        label: format!("{label} of {project}"),
                        paths: vec![path.to_string_lossy().into()],
                        size: n.total,
                        why: if stale { format!("Build output of a project not built for over {STALE_DAYS} days.") } else { "Build output; the project can make it again.".into() },
                        comes_back: back.into(),
                        newest: n.newest,
                        stale,
                        warning,
                    });
                }
                continue; // never look inside
            }
        }
        stack.extend(n.children.iter().copied());
    }
    out.sort_by(|a, b| b.size.cmp(&a.size));
    out
}

/// Guided optimization advisory for virtual disks (WSL2 / Docker `.vhdx`) and
/// Windows system stores (`WinSxS`) that must NEVER be sent to the Recycle Bin.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Advisory {
    pub id: String,
    pub title: String,
    pub path: String,
    pub size: u64,
    pub why: String,
    pub command: String,
}

const MIN_VHDX_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GB
const MIN_WINSXS_BYTES: u64 = 10 * 1024 * 1024 * 1024; // 10 GB

fn push_vhdx(out: &mut Vec<Advisory>, seen: &mut std::collections::HashSet<String>, p: PathBuf, size: u64, label: &str) {
    if size < MIN_VHDX_BYTES {
        return;
    }
    let s = p.to_string_lossy().into_owned();
    if !seen.insert(s.to_ascii_lowercase()) {
        return;
    }
    out.push(Advisory {
        id: format!("vhdx:{s}"),
        title: format!("{label} virtual disk"),
        path: s.clone(),
        size,
        why: "Deleting files inside WSL2 or Docker does not shrink the Windows .vhdx file automatically. Quit Docker Desktop, shut down WSL, then compact it safely in an Admin PowerShell.".into(),
        command: format!("wsl --shutdown; Optimize-VHD -Path \"{s}\" -Mode Full"),
    });
}

/// Finds read-only guided optimizations (WSL2 / Docker `.vhdx` disks and WinSxS).
pub fn find_advisories(home: Option<&Path>, scan: Option<&Scan>) -> Vec<Advisory> {
    let mut out: Vec<Advisory> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

    if let Some(h) = home {
        for (label, rel) in [
            ("Docker Desktop", r"AppData\Local\Docker\wsl\data\ext4.vhdx"),
            ("Docker Desktop", r"AppData\Local\Docker\wsl\disk\docker_data.vhdx"),
        ] {
            let p = h.join(rel);
            if let Ok(m) = std::fs::metadata(&p) {
                push_vhdx(&mut out, &mut seen, p, m.len(), label);
            }
        }
        if let Ok(rd) = std::fs::read_dir(h.join(r"AppData\Local\Packages")) {
            for e in rd.flatten() {
                let p = e.path().join("LocalState").join("ext4.vhdx");
                if let Ok(m) = std::fs::metadata(&p) {
                    push_vhdx(&mut out, &mut seen, p, m.len(), "WSL2");
                }
            }
        }
        #[cfg(target_os = "macos")]
        {
            let docker_raw = h.join("Library/Containers/com.docker.docker/Data/vms/0/data/Docker.raw");
            if let Ok(m) = std::fs::metadata(&docker_raw) {
                if m.len() >= MIN_VHDX_BYTES {
                    let s = docker_raw.to_string_lossy().into_owned();
                    if seen.insert(s.to_ascii_lowercase()) {
                        out.push(Advisory {
                            id: format!("docker-raw:{s}"),
                            title: "Docker Desktop virtual disk (Docker.raw)".into(),
                            path: s,
                            size: m.len(),
                            why: "Docker's VM disk image on macOS grows as images accumulate. Prune unused images/volumes in Terminal, or reduce Disk image size in Docker Desktop Settings.".into(),
                            command: "docker system prune -a --volumes".into(),
                        });
                    }
                }
            }
        }
    }

    if let Some(s) = scan {
        for (i, n) in s.nodes.iter().enumerate() {
            let id = i as u32;
            for f in &n.big_files {
                if f.name.to_ascii_lowercase().ends_with(".vhdx") && f.size >= MIN_VHDX_BYTES {
                    let mut p = s.path_of(id);
                    p.push(&f.name);
                    let label = if p.to_string_lossy().to_ascii_lowercase().contains("docker") { "Docker" } else { "WSL2 / Hyper-V" };
                    push_vhdx(&mut out, &mut seen, p, f.size, label);
                }
            }
            if n.name.eq_ignore_ascii_case("WinSxS") && n.total >= MIN_WINSXS_BYTES {
                let p = s.path_of(id).to_string_lossy().into_owned();
                if seen.insert(p.to_ascii_lowercase()) {
                    out.push(Advisory {
                        id: format!("winsxs:{p}"),
                        title: "Windows Component Store (WinSxS)".into(),
                        path: p,
                        size: n.total,
                        why: "Never delete files in WinSxS manually. Use Windows' built-in DISM cleanup in an Admin Command Prompt to remove superseded update files safely.".into(),
                        command: "Dism.exe /online /Cleanup-Image /StartComponentCleanup".into(),
                    });
                }
            }
        }
    }

    out.sort_by(|a, b| b.size.cmp(&a.size));
    out
}

/// Everything worth cleaning: caches and temp (always), project output (when a scan exists).
pub fn find(home: Option<&Path>, scan: Option<&Scan>) -> Vec<Candidate> {
    let now = now_secs();
    let mut out = Vec::new();
    if let Some(h) = home {
        out.extend(cache_candidates(h, now));
    }
    out.extend(temp_candidate(now));
    if let Some(s) = scan {
        out.extend(artifact_candidates(s, MIN_ARTIFACT, now, |p| p.exists()));
    }
    out
}

/// Moves exactly the given paths to the Recycle Bin, one by one, measuring first.
/// Only paths that `find` offered are accepted (`allowed`), so nothing else can be removed.
pub fn to_recycle_bin(paths: &[String], allowed: &[String]) -> CleanResult {
    let mut r = CleanResult::default();
    for p in paths {
        if !allowed.iter().any(|a| a == p) {
            r.failed.push((p.clone(), "not one of the suggested items".into()));
            continue;
        }
        let path = Path::new(p);
        if !path.exists() {
            continue;
        }
        let size = if path.is_dir() { measure(path).0 } else { std::fs::metadata(path).map(|m| m.len()).unwrap_or(0) };
        match trash::delete(path) {
            Ok(()) if !path.exists() => {
                r.freed += size;
                r.moved.push(p.clone());
            }
            Ok(()) => r.failed.push((p.clone(), "Windows kept it (in use or too big for the Recycle Bin)".into())),
            Err(e) => r.failed.push((p.clone(), e.to_string())),
        }
    }
    r
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scan::DirNode;

    fn node(name: &str, parent: Option<u32>, children: Vec<u32>, total: u64, newest: i64) -> DirNode {
        DirNode { name: name.into(), parent, children, total, newest, ..Default::default() }
    }

    #[test]
    fn build_folders_are_recognised_only_inside_projects() {
        let yes = |_: &str| true;
        let no = |_: &str| false;
        assert_eq!(artifact_kind("node_modules", yes).unwrap().0, "node_modules");
        assert!(artifact_kind("node_modules", no).is_none(), "no package.json next to it");
        assert!(artifact_kind("target", no).is_none(), "a folder called target is not always Rust output");
        assert!(artifact_kind("Documents", yes).is_none());
    }

    #[test]
    fn artifacts_are_listed_biggest_first_without_nested_ones() {
        // root(0) -> shop(1) -> node_modules(2) -> node_modules(3, nested)
        //         -> billing(4) -> target(5)
        //         -> tiny(6) -> node_modules(7, too small)
        let mb = 1024 * 1024;
        let nodes = vec![
            node("root", None, vec![1, 4, 6], 0, 0),
            node("shop", Some(0), vec![2], 0, 0),
            node("node_modules", Some(1), vec![3], 300 * mb, 1_000),
            node("node_modules", Some(2), vec![], 100 * mb, 1_000),
            node("billing", Some(0), vec![5], 0, 0),
            node("target", Some(4), vec![], 900 * mb, 100 * 86400),
            node("tiny", Some(0), vec![7], 0, 0),
            node("node_modules", Some(6), vec![], mb, 0),
        ];
        let scan = Scan { root_path: PathBuf::from("R"), nodes, ..Default::default() };
        let now = 100 * 86400 + 10;
        let found = artifact_candidates(&scan, MIN_ARTIFACT, now, |p| {
            let s = p.to_string_lossy();
            s.ends_with("package.json") || s.ends_with("Cargo.toml")
        });
        let labels: Vec<_> = found.iter().map(|c| (c.label.as_str(), c.size / mb, c.stale)).collect();
        assert_eq!(labels, vec![("Rust build output of billing", 900, false), ("node_modules of shop", 300, true)]);
    }

    #[test]
    fn project_names_skip_generic_folders() {
        // Built from parts so the separator is right on every OS.
        let path = |parts: &[&str]| parts.iter().collect::<PathBuf>();
        assert_eq!(project_name(&path(&["code", "jefecito", "src-tauri", "target"])), "jefecito/src-tauri");
        assert_eq!(project_name(&path(&["code", "yapper", "node_modules"])), "yapper");
    }

    #[test]
    fn temp_skips_recent_items_and_claude() {
        let dir = std::env::temp_dir().join(format!("xt-clean-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("claude")).unwrap();
        std::fs::write(dir.join("old.tmp"), b"x").unwrap();
        // "now" two days ahead: old.tmp looks two days old, claude is still skipped.
        let later = SystemTime::now() + Duration::from_secs(2 * 86400);
        let items = temp_items(&dir, later);
        let names: Vec<_> = items.iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(names, vec!["old.tmp"]);
        assert!(temp_items(&dir, SystemTime::now()).is_empty(), "nothing is a day old yet");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn only_suggested_paths_can_be_removed() {
        let r = to_recycle_bin(&["C:\\Windows".into()], &["C:\\somewhere\\else".into()]);
        assert!(r.moved.is_empty());
        assert_eq!(r.failed.len(), 1);
    }

    #[test]
    fn advisories_detect_vhdx_and_winsxs_from_scan() {
        let gb = 1024 * 1024 * 1024;
        let mut root = node("C:", None, vec![1, 2], 0, 0);
        let mut docker = node("Docker", Some(0), vec![], 5 * gb, 0);
        docker.big_files.push(crate::scan::FileEntry { name: "docker_data.vhdx".into(), size: 5 * gb, modified: 0 });
        let winsxs = node("WinSxS", Some(0), vec![], 18 * gb, 0);
        root.total = 23 * gb;
        let scan = Scan { root_path: PathBuf::from("C:\\"), nodes: vec![root, docker, winsxs], ..Default::default() };
        let adv = find_advisories(None, Some(&scan));
        assert_eq!(adv.len(), 2);
        assert!(adv[0].command.contains("StartComponentCleanup"));
        assert!(adv[1].command.contains("Optimize-VHD"));
    }
}
