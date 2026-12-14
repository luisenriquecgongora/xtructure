//! What the UI shows from a finished scan (scan.rs): one folder's contents for the
//! treemap, and the "top 10" folders that hold the space.
//!
//! A plain "biggest folders" list is useless: `C:\Users` is always biggest because
//! it contains everything. A *heavy folder* is one you can act on:
//! - its space is its own, not passed down from one child: its biggest child folder
//!   holds less than `CONCENTRATION` of it, and
//! - it is not a broad container: it holds at most `MAX_SHARE` of the whole scan
//!   (a home folder spread over AppData, Music and code is opened, not listed).
//! The top 10 are the biggest heavy folders that do not contain one another, so each
//! names a different place to act.

use std::collections::HashMap;
use serde::Serialize;

use crate::scan::{DirNode, FileEntry, Scan};

/// A folder is "heavy" when no single child folder holds this share of it or more.
pub const CONCENTRATION: f64 = 0.6;
/// Folders holding more than this share of the whole scan are too broad to list.
pub const MAX_SHARE: f64 = 0.08;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FolderItem {
    pub id: u32,
    pub name: String,
    pub path: String,
    pub size: u64,
    pub files: u64,
    pub cloud_bytes: u64,
    pub newest: i64,
    pub has_children: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FolderView {
    pub folder: FolderItem,
    /// Ancestors from the scan root down to (not including) this folder.
    pub trail: Vec<FolderItem>,
    /// Child folders, biggest first.
    pub folders: Vec<FolderItem>,
    /// Files directly here of at least scan::BIG_FILE, biggest first.
    pub files: Vec<FileEntry>,
    /// Bytes and count of the smaller files directly here.
    pub small_bytes: u64,
    pub small_files: u64,
    pub unreadable: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TopFile {
    pub folder_id: u32,
    pub path: String,
    #[serde(flatten)]
    pub file: FileEntry,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub root: String,
    pub total: u64,
    pub files: u64,
    pub folders: u64,
    pub cloud_bytes: u64,
    pub unreadable: u64,
    pub seconds: f64,
    pub cancelled: bool,
    pub scanned_at: i64,
    pub heavy: Vec<FolderItem>,
    pub top_files: Vec<TopFile>,
    pub by_ext: Vec<(String, u64)>,
    pub by_age: crate::scan::AgeBuckets,
}

pub fn item(scan: &Scan, id: u32) -> FolderItem {
    let n = &scan.nodes[id as usize];
    FolderItem {
        id,
        name: n.name.clone(),
        path: scan.path_of(id).to_string_lossy().into_owned(),
        size: n.total,
        files: n.total_files,
        cloud_bytes: n.cloud_bytes,
        newest: n.newest,
        has_children: !n.children.is_empty(),
    }
}

pub fn folder_view(scan: &Scan, id: u32) -> Option<FolderView> {
    let n = scan.nodes.get(id as usize)?;
    let mut trail = vec![];
    let mut cur = n.parent;
    while let Some(p) = cur {
        trail.push(item(scan, p));
        cur = scan.nodes[p as usize].parent;
    }
    trail.reverse();
    let mut folders: Vec<FolderItem> = n.children.iter().map(|&c| item(scan, c)).collect();
    folders.sort_by(|a, b| b.size.cmp(&a.size));
    let big: u64 = n.big_files.iter().map(|f| f.size).sum();
    Some(FolderView {
        folder: item(scan, id),
        trail,
        folders,
        files: n.big_files.clone(),
        small_bytes: n.own_bytes.saturating_sub(big),
        small_files: n.own_files.saturating_sub(n.big_files.len() as u64),
        unreadable: n.unreadable,
    })
}

/// A building in the city view: a child folder of a district, or a big file in it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Building {
    /// Folder id to open on click; None for a file or the "rest" block.
    pub id: Option<u32>,
    pub name: String,
    pub size: u64,
    /// "folder", "file" or "rest" (small files and folders past the cap, summed).
    pub kind: String,
    /// Newest change below, seconds since 1970 (0 unknown): old data looks weathered.
    pub newest: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct District {
    pub folder: FolderItem,
    pub buildings: Vec<Building>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityView {
    pub folder: FolderItem,
    pub trail: Vec<FolderItem>,
    /// Child folders of the open folder, biggest first, each with its own contents.
    pub districts: Vec<District>,
    /// Big files and small files directly in the open folder, as one district of loose buildings.
    pub loose: Vec<Building>,
}

fn contents(scan: &Scan, id: u32, max: usize) -> Vec<Building> {
    let n = &scan.nodes[id as usize];
    let mut all: Vec<Building> = n
        .children
        .iter()
        .map(|&c| {
            let k = &scan.nodes[c as usize];
            Building { id: Some(c), name: k.name.clone(), size: k.total, kind: "folder".into(), newest: k.newest }
        })
        .chain(n.big_files.iter().map(|f| Building { id: None, name: f.name.clone(), size: f.size, kind: "file".into(), newest: f.modified }))
        .filter(|b| b.size > 0)
        .collect();
    all.sort_by(|a, b| b.size.cmp(&a.size));
    let big: u64 = n.big_files.iter().map(|f| f.size).sum();
    let mut rest = n.own_bytes.saturating_sub(big);
    if all.len() > max {
        rest += all.split_off(max.saturating_sub(1)).iter().map(|b| b.size).sum::<u64>();
    }
    if rest > 0 {
        all.push(Building { id: None, name: "Everything else".into(), size: rest, kind: "rest".into(), newest: n.newest });
    }
    all
}

/// The open folder as a city: up to `max_districts` child folders, each with up to
/// `max_buildings` buildings; whatever is past a cap is summed into one "rest" building.
pub fn city_view(scan: &Scan, id: u32, max_districts: usize, max_buildings: usize) -> Option<CityView> {
    let view = folder_view(scan, id)?;
    let districts = view
        .folders
        .iter()
        .filter(|f| f.size > 0)
        .take(max_districts)
        .map(|f| District { folder: f.clone(), buildings: contents(scan, f.id, max_buildings) })
        .collect();
    let loose: Vec<Building> = contents(scan, id, max_buildings).into_iter().filter(|b| b.kind != "folder").collect();
    Some(CityView { folder: view.folder, trail: view.trail, districts, loose })
}

fn is_heavy(nodes: &[DirNode], id: usize, max_size: f64) -> bool {
    let n = &nodes[id];
    if n.total == 0 || n.total as f64 > max_size {
        return false;
    }
    let biggest_child = n.children.iter().map(|&c| nodes[c as usize].total).max().unwrap_or(0);
    (biggest_child as f64) < CONCENTRATION * n.total as f64
}

fn is_ancestor(nodes: &[DirNode], ancestor: u32, mut id: u32) -> bool {
    while let Some(p) = nodes[id as usize].parent {
        if p == ancestor {
            return true;
        }
        id = p;
    }
    false
}

/// The `limit` biggest heavy folders, none inside another, biggest first. Folders bigger
/// than `max_share` of the scan are never listed (see the module notes).
pub fn heavy_folders(nodes: &[DirNode], limit: usize, max_share: f64) -> Vec<u32> {
    let max_size = max_share * nodes.first().map(|n| n.total).unwrap_or(0) as f64;
    let mut candidates: Vec<u32> = (1..nodes.len()).filter(|&i| is_heavy(nodes, i, max_size)).map(|i| i as u32).collect();
    candidates.sort_by(|&a, &b| nodes[b as usize].total.cmp(&nodes[a as usize].total));
    let mut chosen: Vec<u32> = vec![];
    for c in candidates {
        if chosen.len() >= limit {
            break;
        }
        if chosen.iter().any(|&k| is_ancestor(nodes, k, c) || is_ancestor(nodes, c, k)) {
            continue;
        }
        chosen.push(c);
    }
    chosen
}

pub fn summary(scan: &Scan) -> Summary {
    let root = &scan.nodes[0];
    Summary {
        root: scan.root_path.to_string_lossy().into_owned(),
        total: root.total,
        files: root.total_files,
        folders: scan.nodes.len() as u64,
        cloud_bytes: root.cloud_bytes,
        unreadable: scan.unreadable,
        seconds: scan.seconds,
        cancelled: scan.cancelled,
        scanned_at: scan.scanned_at,
        heavy: heavy_folders(&scan.nodes, 10, MAX_SHARE).into_iter().map(|id| item(scan, id)).collect(),
        top_files: scan
            .top_files
            .iter()
            .take(20)
            .map(|(dir, f)| TopFile { folder_id: *dir, path: scan.path_of(*dir).join(&f.name).to_string_lossy().into_owned(), file: f.clone() })
            .collect(),
        by_ext: scan.by_ext.iter().take(12).cloned().collect(),
        by_age: scan.by_age.clone(),
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub kind: &'static str,
    pub folder_id: u32,
    pub name: String,
    pub path: String,
    pub size: u64,
}

/// Instant case-insensitive multi-token search across all folders and big files (>= 1 MB)
/// in the scanned tree, returning the biggest `limit` matches.
pub fn search_scan(scan: &Scan, query: &str, limit: usize) -> Vec<SearchHit> {
    let tokens: Vec<String> = query.split_whitespace().map(|t| t.to_ascii_lowercase()).collect();
    if tokens.is_empty() {
        return vec![];
    }
    let matches = |haystack: &str| {
        let low = haystack.to_ascii_lowercase();
        tokens.iter().all(|t| low.contains(t))
    };
    let mut hits = Vec::new();
    for (i, n) in scan.nodes.iter().enumerate() {
        let id = i as u32;
        if i > 0 && n.total > 0 && matches(&n.name) {
            hits.push(SearchHit {
                kind: "folder",
                folder_id: id,
                name: n.name.clone(),
                path: scan.path_of(id).to_string_lossy().into_owned(),
                size: n.total,
            });
        }
        for f in &n.big_files {
            if matches(&f.name) {
                let mut p = scan.path_of(id);
                p.push(&f.name);
                hits.push(SearchHit {
                    kind: "file",
                    folder_id: id,
                    name: f.name.clone(),
                    path: p.to_string_lossy().into_owned(),
                    size: f.size,
                });
            }
        }
    }
    hits.sort_by(|a, b| b.size.cmp(&a.size));
    hits.truncate(limit);
    hits
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GrowthEntry {
    pub id: u32,
    pub name: String,
    pub path: String,
    pub delta: i64,
    pub current: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GrowthDiff {
    pub prev_scanned_at: i64,
    pub cur_scanned_at: i64,
    pub delta_total: i64,
    pub grew: Vec<GrowthEntry>,
    pub shrank: Vec<GrowthEntry>,
}

/// Compares a current scan against a prior snapshot of the same root and surfaces
/// the most specific folders that grew or shrank (never listing both parent and child).
pub fn growth_diff(prev: &Scan, cur: &Scan, min_delta: u64, limit: usize) -> GrowthDiff {
    let mut prev_sizes: HashMap<String, u64> = HashMap::with_capacity(prev.nodes.len());
    for (i, n) in prev.nodes.iter().enumerate() {
        prev_sizes.insert(prev.path_of(i as u32).to_string_lossy().to_ascii_lowercase(), n.total);
    }
    let prev_total = prev.nodes.first().map(|n| n.total).unwrap_or(0) as i64;
    let cur_total = cur.nodes.first().map(|n| n.total).unwrap_or(0) as i64;

    let mut deltas: Vec<(u32, i64)> = Vec::new();
    for (i, n) in cur.nodes.iter().enumerate().skip(1) {
        let p = cur.path_of(i as u32).to_string_lossy().to_ascii_lowercase();
        let before = prev_sizes.get(&p).copied().unwrap_or(0) as i64;
        let d = n.total as i64 - before;
        if d.unsigned_abs() >= min_delta {
            deltas.push((i as u32, d));
        }
    }

    // Prefer the most specific folder whose own delta isn't just passed up from one child.
    let pick = |positive: bool| -> Vec<GrowthEntry> {
        let mut cands: Vec<(u32, i64)> = deltas.iter().copied().filter(|&(_, d)| if positive { d > 0 } else { d < 0 }).collect();
        // Sort deepest-first on equal magnitude so leaf culprits win over ancestors like C:\Users.
        cands.sort_by(|a, b| b.1.abs().cmp(&a.1.abs()));
        let mut chosen: Vec<(u32, i64)> = Vec::new();
        for (id, d) in cands {
            // Skip if a child already accounts for >= 70% of this folder's delta.
            let n = &cur.nodes[id as usize];
            let child_dom = n.children.iter().any(|&c| {
                let cp = cur.path_of(c).to_string_lossy().to_ascii_lowercase();
                let cd = cur.nodes[c as usize].total as i64 - prev_sizes.get(&cp).copied().unwrap_or(0) as i64;
                (positive && cd > 0 && cd as f64 >= 0.7 * d as f64) || (!positive && cd < 0 && cd.abs() as f64 >= 0.7 * d.abs() as f64)
            });
            if child_dom {
                continue;
            }
            if chosen.iter().any(|&(k, _)| is_ancestor(&cur.nodes, k, id) || is_ancestor(&cur.nodes, id, k)) {
                continue;
            }
            chosen.push((id, d));
            if chosen.len() >= limit {
                break;
            }
        }
        chosen
            .into_iter()
            .map(|(id, delta)| GrowthEntry {
                id,
                name: cur.nodes[id as usize].name.clone(),
                path: cur.path_of(id).to_string_lossy().into_owned(),
                delta,
                current: cur.nodes[id as usize].total,
            })
            .collect()
    };

    GrowthDiff {
        prev_scanned_at: prev.scanned_at,
        cur_scanned_at: cur.scanned_at,
        delta_total: cur_total - prev_total,
        grew: pick(true),
        shrank: pick(false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scan::roll_up;

    /// root -> users -> me -> {music (80: songs 45 + samples 35), code (40: a 20, b 20)}, windows 30
    fn sample() -> Vec<DirNode> {
        let mk = |name: &str, parent: Option<u32>, own: u64| DirNode { name: name.into(), parent, own_bytes: own, ..Default::default() };
        let mut n = vec![
            mk("C:", None, 0),           // 0
            mk("users", Some(0), 0),     // 1
            mk("me", Some(1), 0),        // 2
            mk("music", Some(2), 0),     // 3
            mk("songs", Some(3), 45),    // 4
            mk("samples", Some(3), 35),  // 5
            mk("code", Some(2), 0),      // 6
            mk("a", Some(6), 20),        // 7
            mk("b", Some(6), 20),        // 8
            mk("windows", Some(0), 30),  // 9
        ];
        for (i, p) in [(1, 0), (2, 1), (3, 2), (4, 3), (5, 3), (6, 2), (7, 6), (8, 6), (9, 0)] {
            n[p].children.push(i as u32);
        }
        roll_up(&mut n);
        n
    }

    #[test]
    fn heavy_folders_skip_plain_containers() {
        let n = sample();
        assert_eq!(n[0].total, 150);
        // users and me only pass their size down (me: music holds 80/120 = 67%); music splits 45/35.
        let names: Vec<&str> = heavy_folders(&n, 10, 1.0).iter().map(|&i| n[i as usize].name.as_str()).collect();
        assert_eq!(names, vec!["music", "code", "windows"]);
    }

    #[test]
    fn heavy_folders_never_list_a_folder_and_its_parent() {
        let n = sample();
        let ids = heavy_folders(&n, 10, 1.0);
        for &a in &ids {
            for &b in &ids {
                assert!(a == b || !is_ancestor(&n, a, b), "{} contains {}", n[a as usize].name, n[b as usize].name);
            }
        }
        assert_eq!(heavy_folders(&n, 1, 1.0).len(), 1);
    }

    #[test]
    fn broad_folders_are_opened_instead_of_listed() {
        let n = sample();
        // At most 30% of 150 = 45: music (80) is too broad, so its children are listed instead.
        let names: Vec<&str> = heavy_folders(&n, 10, 0.3).iter().map(|&i| n[i as usize].name.as_str()).collect();
        assert_eq!(names, vec!["songs", "code", "samples", "windows"]);
    }

    #[test]
    fn a_city_has_one_district_per_child_folder_with_its_buildings() {
        let scan = Scan { root_path: "C:\\".into(), nodes: sample(), ..Default::default() };
        let c = city_view(&scan, 2, 10, 10).unwrap();
        assert_eq!(c.districts.iter().map(|d| d.folder.name.as_str()).collect::<Vec<_>>(), vec!["music", "code"]);
        let music = &c.districts[0];
        assert_eq!(music.buildings.iter().map(|b| (b.name.as_str(), b.size)).collect::<Vec<_>>(), vec![("songs", 45), ("samples", 35)]);
        assert_eq!(music.buildings[0].id, Some(4));
        // A cap of 1 building folds everything into one "rest" block of the same total.
        let capped = city_view(&scan, 2, 1, 1).unwrap();
        assert_eq!(capped.districts.len(), 1);
        assert_eq!(capped.districts[0].buildings.len(), 1);
        assert_eq!(capped.districts[0].buildings[0].kind, "rest");
        assert_eq!(capped.districts[0].buildings[0].size, 80);
        // Files directly in a folder become loose buildings.
        let root = city_view(&scan, 0, 10, 10).unwrap();
        assert!(root.loose.is_empty());
        let songs = city_view(&scan, 4, 10, 10).unwrap();
        assert_eq!(songs.loose.iter().map(|b| (b.kind.as_str(), b.size)).collect::<Vec<_>>(), vec![("rest", 45)]);
    }

    #[test]
    fn a_folder_view_lists_children_biggest_first_with_its_trail() {
        let scan = Scan { root_path: "C:\\".into(), nodes: sample(), ..Default::default() };
        let v = folder_view(&scan, 3).unwrap();
        assert_eq!(v.folders.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), vec!["songs", "samples"]);
        assert_eq!(v.trail.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), vec!["C:", "users", "me"]);
        assert!(v.folder.path.ends_with("music"));
        assert!(folder_view(&scan, 99).is_none());
    }

    #[test]
    fn search_scan_matches_folders_and_big_files_case_insensitively() {
        let mut nodes = sample();
        nodes[4].big_files.push(FileEntry { name: "Final_Mix.mp4".into(), size: 99, modified: 0 });
        let scan = Scan { root_path: "C:\\".into(), nodes, ..Default::default() };
        let hits = search_scan(&scan, "mix mp4", 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].kind, "file");
        assert_eq!(hits[0].folder_id, 4);
        let fhits = search_scan(&scan, "MUS", 10);
        assert_eq!(fhits[0].name, "music");
        assert!(search_scan(&scan, "   ", 10).is_empty());
    }

    #[test]
    fn growth_diff_pinpoints_specific_folders_that_grew_or_shrank() {
        let prev = Scan { root_path: "C:\\".into(), nodes: sample(), scanned_at: 100, ..Default::default() };
        let mut cur_nodes = sample();
        cur_nodes[4].own_bytes += 50; // songs grew by 50
        cur_nodes[9].own_bytes = 5;   // windows shrank by 25
        roll_up(&mut cur_nodes);
        let cur = Scan { root_path: "C:\\".into(), nodes: cur_nodes, scanned_at: 200, ..Default::default() };
        let diff = growth_diff(&prev, &cur, 10, 5);
        assert_eq!(diff.delta_total, 25);
        assert_eq!(diff.grew.len(), 1);
        assert_eq!(diff.grew[0].name, "songs");
        assert_eq!(diff.grew[0].delta, 50);
        assert_eq!(diff.shrank.len(), 1);
        assert_eq!(diff.shrank[0].name, "windows");
        assert_eq!(diff.shrank[0].delta, -25);
    }
}
