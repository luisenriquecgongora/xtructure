//! The disk scan: walks a folder (or a whole drive) with one worker per CPU and
//! builds a tree of folders with their sizes.
//!
//! - Folders are nodes in one arena (`Vec<DirNode>`); a child is always created
//!   after its parent, so totals add up in one backward pass (`roll_up`).
//! - Only files of at least `BIG_FILE` bytes are kept by name (shown as their own
//!   blocks); smaller ones are summed per folder. That keeps a 3-million-file
//!   drive in a few hundred MB at most.
//! - Junctions and symlinks are not followed, so nothing is counted twice and a
//!   scan never loops.
//! - Files that only live in the cloud (OneDrive / Google Drive "online only"
//!   placeholders) take no disk space: they are summed as `cloud_bytes`, not size.

use std::collections::VecDeque;
use std::io::{BufReader, BufWriter};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Files this big or bigger are kept by name.
pub const BIG_FILE: u64 = 1024 * 1024;
/// Biggest files kept for the whole scan.
pub const TOP_FILES: usize = 50;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub size: u64,
    /// Seconds since 1970, 0 when unknown.
    pub modified: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DirNode {
    pub name: String,
    pub parent: Option<u32>,
    pub children: Vec<u32>,
    /// Files directly in this folder.
    pub own_bytes: u64,
    pub own_files: u64,
    /// Files directly here that are kept by name (>= BIG_FILE).
    pub big_files: Vec<FileEntry>,
    /// Everything below, this folder included (after roll_up).
    pub total: u64,
    pub total_files: u64,
    pub cloud_bytes: u64,
    /// Newest file change below, seconds since 1970.
    pub newest: i64,
    /// The folder could not be read (no permission, gone).
    pub unreadable: bool,
}

/// Bytes per age bucket of files: changed in the last 30 days, 6 months, year, or older.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgeBuckets {
    pub month: u64,
    pub half_year: u64,
    pub year: u64,
    pub older: u64,
}

impl AgeBuckets {
    pub fn add(&mut self, modified: i64, now: i64, size: u64) {
        let days = (now - modified).max(0) / 86_400;
        match days {
            0..=29 => self.month += size,
            30..=181 => self.half_year += size,
            182..=364 => self.year += size,
            _ => self.older += size,
        }
    }
    fn merge(&mut self, o: &AgeBuckets) {
        self.month += o.month;
        self.half_year += o.half_year;
        self.year += o.year;
        self.older += o.older;
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Scan {
    pub root_path: PathBuf,
    pub nodes: Vec<DirNode>,
    /// Biggest files, largest first: (size, node id of the folder, entry).
    pub top_files: Vec<(u32, FileEntry)>,
    /// Bytes per lower-case extension ("" for none).
    pub by_ext: Vec<(String, u64)>,
    pub by_age: AgeBuckets,
    pub unreadable: u64,
    pub seconds: f64,
    pub cancelled: bool,
    /// Unix timestamp (seconds) when this scan completed.
    #[serde(default)]
    pub scanned_at: i64,
}

/// Normalizes a drive or folder path into a stable cache key.
/// Windows: `C:` / `c:/` -> `c:\`, `C:\Users\me\` -> `c:\users\me`.
/// macOS/Linux: `/Users/me/` -> `/Users/me` (case-folded on macOS APFS), `/` stays `/`.
pub fn cache_key(path: &str) -> String {
    let trimmed = path.trim();
    if cfg!(windows) {
        let mut s = trimmed.replace('/', "\\").to_ascii_lowercase();
        if s.len() == 2 && s.as_bytes()[1] == b':' {
            s.push('\\');
        } else {
            while s.len() > 3 && s.ends_with('\\') {
                s.pop();
            }
        }
        s
    } else {
        let mut s = trimmed.replace('\\', "/");
        if cfg!(target_os = "macos") {
            s = s.to_ascii_lowercase();
        }
        while s.len() > 1 && s.ends_with('/') {
            s.pop();
        }
        s
    }
}

/// Deterministic filename inside `<data_dir>/scans/` for a normalized root path.
pub fn cache_file(data_dir: &Path, path: &str) -> PathBuf {
    let key = cache_key(path);
    // FNV-1a 64-bit hash keeps file names short and safe on every OS.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in key.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    let prefix: String = key.chars().filter(|c| c.is_ascii_alphanumeric()).take(12).collect();
    data_dir.join("scans").join(format!("{prefix}-{hash:016x}.json"))
}

/// Previous-snapshot path for computing "What grew since last scan" diffs.
pub fn prev_cache_file(data_dir: &Path, path: &str) -> PathBuf {
    cache_file(data_dir, path).with_extension("prev.json")
}

/// Atomically writes a finished scan snapshot to disk, keeping the prior snapshot
/// as `.prev.json` so the UI can show what grew or shrank since the last scan.
pub fn save_cache(data_dir: &Path, scan: &Scan) {
    if scan.cancelled || scan.nodes.is_empty() {
        return;
    }
    let path = cache_file(data_dir, &scan.root_path.to_string_lossy());
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if path.exists() {
        let prev = prev_cache_file(data_dir, &scan.root_path.to_string_lossy());
        let _ = std::fs::copy(&path, &prev);
    }
    let tmp = path.with_extension("json.tmp");
    if let Ok(f) = std::fs::File::create(&tmp) {
        if serde_json::to_writer(BufWriter::new(f), scan).is_ok() {
            let _ = std::fs::rename(&tmp, &path);
        } else {
            let _ = std::fs::remove_file(&tmp);
        }
    }
}

/// Loads a cached scan snapshot from disk, if one exists and parses cleanly.
pub fn load_cache(data_dir: &Path, root_path: &str) -> Option<Scan> {
    let f = std::fs::File::open(cache_file(data_dir, root_path)).ok()?;
    let scan: Scan = serde_json::from_reader(BufReader::new(f)).ok()?;
    (!scan.nodes.is_empty()).then_some(scan)
}

/// Loads the previous cached scan snapshot for diffing against the current scan.
pub fn load_prev_cache(data_dir: &Path, root_path: &str) -> Option<Scan> {
    let f = std::fs::File::open(prev_cache_file(data_dir, root_path)).ok()?;
    let scan: Scan = serde_json::from_reader(BufReader::new(f)).ok()?;
    (!scan.nodes.is_empty()).then_some(scan)
}

/// Lists all cached scan roots and their timestamps from `<data_dir>/scans/`.
pub fn list_cached(data_dir: &Path) -> Vec<(String, i64)> {
    #[derive(Deserialize)]
    struct Head {
        root_path: PathBuf,
        #[serde(default)]
        scanned_at: i64,
    }
    let Ok(rd) = std::fs::read_dir(data_dir.join("scans")) else { return vec![] };
    let mut out = Vec::new();
    for entry in rd.flatten() {
        let p = entry.path();
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if !name.ends_with(".json") || name.ends_with(".prev.json") {
            continue;
        }
        if let Ok(f) = std::fs::File::open(&p) {
            if let Ok(h) = serde_json::from_reader::<_, Head>(BufReader::new(f)) {
                out.push((h.root_path.to_string_lossy().into_owned(), h.scanned_at));
            }
        }
    }
    out
}

impl Scan {
    /// Full path of a folder node.
    pub fn path_of(&self, id: u32) -> PathBuf {
        let mut parts = vec![];
        let mut cur = Some(id);
        while let Some(i) = cur {
            let n = &self.nodes[i as usize];
            if n.parent.is_none() {
                break;
            }
            parts.push(n.name.clone());
            cur = n.parent;
        }
        let mut p = self.root_path.clone();
        for part in parts.iter().rev() {
            p.push(part);
        }
        p
    }
}

/// Live counters a scan updates while it runs, read by the progress events.
#[derive(Default)]
pub struct Progress {
    pub files: AtomicU64,
    pub dirs: AtomicU64,
    pub bytes: AtomicU64,
    pub cancel: AtomicBool,
    pub current: Mutex<String>,
}

fn now_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn secs(t: std::io::Result<SystemTime>) -> i64 {
    t.ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// What a directory entry is, from its metadata, without following links.
#[derive(Debug, PartialEq)]
pub enum Kind {
    Dir,
    File,
    /// Online-only cloud placeholder: no bytes on this disk. Only detected on Windows.
    #[cfg_attr(not(windows), allow(dead_code))]
    CloudFile,
    /// Symlink or junction: not followed.
    Skip,
}

#[cfg(windows)]
fn kind_of(md: &std::fs::Metadata) -> Kind {
    use std::os::windows::fs::MetadataExt;
    const OFFLINE: u32 = 0x1000;
    const RECALL_ON_OPEN: u32 = 0x40000;
    const RECALL_ON_DATA_ACCESS: u32 = 0x400000;
    // Symlinks and junctions report is_symlink; cloud-sync folders (also reparse points) do not
    // and are followed, so their online-only files are counted as cloud bytes.
    if md.file_type().is_symlink() {
        return Kind::Skip;
    }
    if md.is_dir() {
        return Kind::Dir;
    }
    if md.file_attributes() & (OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS) != 0 {
        return Kind::CloudFile;
    }
    Kind::File
}

#[cfg(not(windows))]
fn kind_of(md: &std::fs::Metadata) -> Kind {
    if md.file_type().is_symlink() {
        Kind::Skip
    } else if md.is_dir() {
        Kind::Dir
    } else {
        Kind::File
    }
}

struct Shared {
    nodes: Mutex<Vec<DirNode>>,
    queue: Mutex<(VecDeque<(u32, PathBuf)>, usize)>, // (work, busy workers)
    wake: Condvar,
}

#[derive(Default)]
struct Local {
    top: Vec<(u32, FileEntry)>,
    ext: std::collections::HashMap<String, u64>,
    age: AgeBuckets,
    unreadable: u64,
}

impl Local {
    fn push_top(&mut self, id: u32, f: &FileEntry) {
        if self.top.len() < TOP_FILES {
            self.top.push((id, f.clone()));
        } else if let Some((min_i, _)) = self.top.iter().enumerate().min_by_key(|(_, (_, e))| e.size) {
            if f.size > self.top[min_i].1.size {
                self.top[min_i] = (id, f.clone());
            }
        }
    }
}

fn scan_dir(shared: &Shared, progress: &Progress, local: &mut Local, id: u32, path: &Path, now: i64) {
    let entries = match std::fs::read_dir(path) {
        Ok(e) => e,
        Err(_) => {
            shared.nodes.lock().unwrap()[id as usize].unreadable = true;
            local.unreadable += 1;
            return;
        }
    };
    let (mut bytes, mut files, mut cloud, mut newest) = (0u64, 0u64, 0u64, 0i64);
    let mut big = vec![];
    let mut subdirs: Vec<(String, PathBuf)> = vec![];
    for entry in entries.flatten() {
        if progress.cancel.load(Ordering::Relaxed) {
            break;
        }
        // On Windows this metadata comes from the directory listing itself: no extra disk read.
        let Ok(md) = entry.metadata() else { local.unreadable += 1; continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        match kind_of(&md) {
            Kind::Skip => {}
            Kind::Dir => subdirs.push((name, entry.path())),
            Kind::CloudFile => cloud += md.len(),
            Kind::File => {
                let size = md.len();
                let modified = secs(md.modified());
                bytes += size;
                files += 1;
                newest = newest.max(modified);
                local.age.add(modified, now, size);
                let ext = Path::new(&name).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
                *local.ext.entry(ext).or_default() += size;
                if size >= BIG_FILE {
                    let f = FileEntry { name, size, modified };
                    local.push_top(id, &f);
                    big.push(f);
                }
            }
        }
    }
    progress.files.fetch_add(files, Ordering::Relaxed);
    progress.bytes.fetch_add(bytes, Ordering::Relaxed);
    progress.dirs.fetch_add(subdirs.len() as u64, Ordering::Relaxed);
    let mut new_ids = Vec::with_capacity(subdirs.len());
    {
        let mut nodes = shared.nodes.lock().unwrap();
        let n = &mut nodes[id as usize];
        n.own_bytes = bytes;
        n.own_files = files;
        n.cloud_bytes = cloud;
        n.newest = newest;
        big.sort_by(|a, b| b.size.cmp(&a.size));
        n.big_files = big;
        for (name, p) in subdirs {
            let child = nodes.len() as u32;
            nodes.push(DirNode { name, parent: Some(id), ..Default::default() });
            nodes[id as usize].children.push(child);
            new_ids.push((child, p));
        }
    }
    if !new_ids.is_empty() {
        let mut q = shared.queue.lock().unwrap();
        q.0.extend(new_ids);
        shared.wake.notify_all();
    }
}

/// Adds every folder's size into its parents. Children always have higher ids.
pub fn roll_up(nodes: &mut [DirNode]) {
    for n in nodes.iter_mut() {
        n.total = n.own_bytes;
        n.total_files = n.own_files;
    }
    for i in (1..nodes.len()).rev() {
        let (total, files, cloud, newest, parent) = {
            let n = &nodes[i];
            (n.total, n.total_files, n.cloud_bytes, n.newest, n.parent)
        };
        if let Some(p) = parent {
            let p = &mut nodes[p as usize];
            p.total += total;
            p.total_files += files;
            p.cloud_bytes += cloud;
            p.newest = p.newest.max(newest);
        }
    }
}

/// Scans `root` with `threads` workers. Reads only: nothing on disk is changed.
pub fn run(root: &Path, threads: usize, progress: &Progress) -> Scan {
    run_with_snapshots(root, threads, progress, None, |_| {})
}

/// Scans `root` while optionally streaming rolled-up partial `Scan` snapshots every
/// `snapshot_every` so the UI can render and grow the 3D City / 2D Map live.
pub fn run_with_snapshots<F>(root: &Path, threads: usize, progress: &Progress, snapshot_every: Option<std::time::Duration>, on_snapshot: F) -> Scan
where
    F: Fn(Scan) + Send + Sync,
{
    let started = std::time::Instant::now();
    let now = now_secs();
    let shared = Arc::new(Shared {
        nodes: Mutex::new(vec![DirNode { name: root.to_string_lossy().into_owned(), ..Default::default() }]),
        queue: Mutex::new((VecDeque::from([(0u32, root.to_path_buf())]), 0)),
        wake: Condvar::new(),
    });
    let finished = AtomicBool::new(false);
    let locals: Vec<Local> = std::thread::scope(|s| {
        let snap_handle = snapshot_every.map(|interval| {
            let shared = Arc::clone(&shared);
            let fin = &finished;
            let on_snap = &on_snapshot;
            s.spawn(move || {
                let mut next = std::time::Instant::now() + interval;
                while !fin.load(Ordering::Relaxed) && !progress.cancel.load(Ordering::Relaxed) {
                    std::thread::sleep(std::time::Duration::from_millis(120));
                    if fin.load(Ordering::Relaxed) || progress.cancel.load(Ordering::Relaxed) {
                        break;
                    }
                    if std::time::Instant::now() >= next && progress.bytes.load(Ordering::Relaxed) > 0 {
                        let mut snap_nodes = shared.nodes.lock().unwrap().clone();
                        roll_up(&mut snap_nodes);
                        if snap_nodes.first().map(|n| n.total).unwrap_or(0) > 0 {
                            on_snap(Scan {
                                root_path: root.to_path_buf(),
                                nodes: snap_nodes,
                                seconds: started.elapsed().as_secs_f64(),
                                ..Default::default()
                            });
                        }
                        next = std::time::Instant::now() + interval;
                    }
                }
            })
        });
        let handles: Vec<_> = (0..threads.max(1))
            .map(|_| {
                let shared = Arc::clone(&shared);
                s.spawn(move || {
                    let mut local = Local::default();
                    loop {
                        let job = {
                            let mut q = shared.queue.lock().unwrap();
                            loop {
                                if progress.cancel.load(Ordering::Relaxed) {
                                    break None;
                                }
                                if let Some(job) = q.0.pop_front() {
                                    q.1 += 1;
                                    break Some(job);
                                }
                                if q.1 == 0 {
                                    break None;
                                }
                                q = shared.wake.wait(q).unwrap();
                            }
                        };
                        let Some((id, path)) = job else {
                            shared.wake.notify_all();
                            break;
                        };
                        if let Ok(mut cur) = progress.current.try_lock() {
                            *cur = path.to_string_lossy().into_owned();
                        }
                        scan_dir(&shared, progress, &mut local, id, &path, now);
                        let mut q = shared.queue.lock().unwrap();
                        q.1 -= 1;
                        if q.1 == 0 && q.0.is_empty() {
                            shared.wake.notify_all();
                        }
                    }
                    local
                })
            })
            .collect();
        let out = handles.into_iter().map(|h| h.join().unwrap_or_default()).collect();
        finished.store(true, Ordering::Relaxed);
        if let Some(h) = snap_handle {
            let _ = h.join();
        }
        out
    });

    let mut nodes = std::mem::take(&mut *shared.nodes.lock().unwrap());
    roll_up(&mut nodes);
    let mut top: Vec<(u32, FileEntry)> = vec![];
    let mut ext = std::collections::HashMap::<String, u64>::new();
    let mut age = AgeBuckets::default();
    let mut unreadable = 0;
    for l in locals {
        top.extend(l.top);
        for (k, v) in l.ext {
            *ext.entry(k).or_default() += v;
        }
        age.merge(&l.age);
        unreadable += l.unreadable;
    }
    top.sort_by(|a, b| b.1.size.cmp(&a.1.size));
    top.truncate(TOP_FILES);
    let mut by_ext: Vec<(String, u64)> = ext.into_iter().collect();
    by_ext.sort_by(|a, b| b.1.cmp(&a.1));
    Scan {
        root_path: root.to_path_buf(),
        nodes,
        top_files: top,
        by_ext,
        by_age: age,
        unreadable,
        seconds: started.elapsed().as_secs_f64(),
        cancelled: progress.cancel.load(Ordering::Relaxed),
        scanned_at: 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tree(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("xtructure-scan-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("a/deep/er")).unwrap();
        fs::create_dir_all(root.join("b")).unwrap();
        fs::write(root.join("top.txt"), vec![0u8; 10]).unwrap();
        fs::write(root.join("a/one.bin"), vec![0u8; 100]).unwrap();
        fs::write(root.join("a/deep/er/big.mp4"), vec![0u8; BIG_FILE as usize + 5]).unwrap();
        fs::write(root.join("b/two.bin"), vec![0u8; 1000]).unwrap();
        root
    }

    #[test]
    fn totals_add_up_through_every_level() {
        let root = tree("totals");
        let s = run(&root, 4, &Progress::default());
        let total = 10 + 100 + 1000 + BIG_FILE + 5;
        assert_eq!(s.nodes[0].total, total);
        assert_eq!(s.nodes[0].total_files, 4);
        assert_eq!(s.nodes.len(), 5, "root, a, deep, er, b");
        let a = s.nodes.iter().position(|n| n.name == "a").unwrap() as u32;
        assert_eq!(s.nodes[a as usize].total, 100 + BIG_FILE + 5);
        assert_eq!(s.path_of(a), root.join("a"));
        assert!(!s.cancelled);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn big_files_are_kept_by_name_and_ranked() {
        let root = tree("big");
        let s = run(&root, 2, &Progress::default());
        assert_eq!(s.top_files.len(), 1, "only the file over 1 MB");
        let (dir, f) = &s.top_files[0];
        assert_eq!(f.name, "big.mp4");
        assert_eq!(s.path_of(*dir), root.join("a").join("deep").join("er"));
        assert_eq!(s.by_ext[0].0, "mp4");
        assert_eq!(s.by_age.month, s.nodes[0].total, "all files were just written");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_cancelled_scan_stops_and_says_so() {
        let root = tree("cancel");
        let p = Progress::default();
        p.cancel.store(true, Ordering::Relaxed);
        let s = run(&root, 2, &p);
        assert!(s.cancelled);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn age_buckets_split_by_days() {
        let mut b = AgeBuckets::default();
        let now = 400 * 86_400;
        b.add(now, now, 1);
        b.add(now - 40 * 86_400, now, 2);
        b.add(now - 200 * 86_400, now, 4);
        b.add(now - 399 * 86_400, now, 8);
        assert_eq!(b, AgeBuckets { month: 1, half_year: 2, year: 4, older: 8 });
    }

    #[test]
    fn cache_round_trips_a_scan_and_normalizes_drive_keys() {
        #[cfg(windows)]
        {
            assert_eq!(cache_key("C:"), cache_key("c:\\"));
            assert_eq!(cache_key("C:\\Users\\demo\\"), cache_key("c:/Users/demo"));
        }
        #[cfg(not(windows))]
        {
            assert_eq!(cache_key("/"), "/");
            assert_eq!(cache_key("/Users/demo/"), cache_key("/Users/demo"));
        }
        let root = tree("cache");
        let mut s = run(&root, 2, &Progress::default());
        s.scanned_at = 1_750_000_000;
        let data_dir = std::env::temp_dir().join(format!("xtructure-cache-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data_dir);
        save_cache(&data_dir, &s);
        let loaded = load_cache(&data_dir, &root.to_string_lossy()).expect("cached scan loads");
        assert_eq!(loaded.nodes.len(), s.nodes.len());
        assert_eq!(loaded.nodes[0].total, s.nodes[0].total);
        assert_eq!(loaded.scanned_at, 1_750_000_000);
        let listed = list_cached(&data_dir);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].1, 1_750_000_000);
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&data_dir);
    }
}
