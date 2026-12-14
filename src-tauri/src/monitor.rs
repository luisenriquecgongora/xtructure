// Memory monitor: RAM, the Windows commit limit (RAM + page file), VRAM per GPU,
// disk read speed (models loading from an external drive), the biggest programs,
// and the local models Ollama has loaded with their VRAM / RAM split.
// A sampler thread takes one Sample every SAMPLE_SECS; the last hour stays in
// memory, one-minute averages and peaks are appended to a local file for 7 days.
// Alerts fire when a limit is crossed, with hysteresis and a cooldown. Read-only,
// except for unloading an Ollama model when the user asks.
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufRead, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

pub const SAMPLE_SECS: u64 = 2;
/// One hour of 2-second samples kept in memory.
pub const LIVE_POINTS: usize = 1800;
/// Minute records kept on disk.
pub const KEEP_DAYS: i64 = 7;
/// Alert when usage reaches this share of the limit…
pub const ALERT_AT: f64 = 0.90;
/// …and again only after it fell below this share (hysteresis)…
pub const REARM_AT: f64 = 0.85;
/// …and at most once per this many seconds per kind.
pub const COOLDOWN_SECS: i64 = 600;
const OLLAMA: &str = "127.0.0.1:11434";

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Gpu {
    pub name: String,
    pub total: u64,
    pub used: u64,
    /// Degrees C and load % when the driver reports them (nvidia-smi).
    pub temp: Option<f32>,
    pub load: Option<f32>,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Program {
    pub pid: u32,
    pub name: String,
    pub ram: u64,
    pub vram: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub name: String,
    /// Bytes the loaded model takes in total…
    pub size: u64,
    /// …and how much of it sits in VRAM (the rest is in RAM and runs on the CPU).
    pub vram: u64,
    pub expires: String,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiskRead {
    pub mount: String,
    pub name: String,
    pub bytes_per_sec: u64,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub t: i64,
    pub ram_used: u64,
    pub ram_total: u64,
    pub commit_used: u64,
    pub commit_limit: u64,
    pub gpus: Vec<Gpu>,
    pub disks: Vec<DiskRead>,
    pub programs: Vec<Program>,
    pub models: Vec<Model>,
    /// Ollama answered (installed and running).
    pub ollama: bool,
}

/// One point of history: the numbers charts need, nothing else.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Point {
    pub t: i64,
    pub ram: u64,
    pub ram_total: u64,
    pub commit: u64,
    pub commit_limit: u64,
    pub vram: u64,
    pub vram_total: u64,
    /// For minute records: the highest values inside the minute.
    #[serde(default)]
    pub ram_max: u64,
    #[serde(default)]
    pub commit_max: u64,
    #[serde(default)]
    pub vram_max: u64,
}

impl Sample {
    /// The dedicated GPU (most VRAM) is the one local models use.
    pub fn main_gpu(&self) -> Option<&Gpu> {
        self.gpus.iter().max_by_key(|g| g.total)
    }

    pub fn point(&self) -> Point {
        let (vram, vram_total) = self.main_gpu().map(|g| (g.used, g.total)).unwrap_or((0, 0));
        Point {
            t: self.t,
            ram: self.ram_used,
            ram_total: self.ram_total,
            commit: self.commit_used,
            commit_limit: self.commit_limit,
            vram,
            vram_total,
            ram_max: self.ram_used,
            commit_max: self.commit_used,
            vram_max: vram,
        }
    }
}

/// Averages a minute of points into one record, keeping the peaks.
pub fn minute_record(points: &[Point]) -> Option<Point> {
    let last = points.last()?;
    let n = points.len() as u64;
    let avg = |f: fn(&Point) -> u64| points.iter().map(f).sum::<u64>() / n;
    let max = |f: fn(&Point) -> u64| points.iter().map(f).max().unwrap_or(0);
    Some(Point {
        t: last.t - last.t % 60,
        ram: avg(|p| p.ram),
        ram_total: last.ram_total,
        commit: avg(|p| p.commit),
        commit_limit: last.commit_limit,
        vram: avg(|p| p.vram),
        vram_total: last.vram_total,
        ram_max: max(|p| p.ram_max.max(p.ram)),
        commit_max: max(|p| p.commit_max.max(p.commit)),
        vram_max: max(|p| p.vram_max.max(p.vram)),
    })
}

// ---------- alerts ----------

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Alert {
    pub t: i64,
    /// "ram", "commit", "vram" or "spill:<model>".
    pub kind: String,
    /// "warn" (approaching a limit) or "info".
    pub level: &'static str,
    pub title: String,
    pub body: String,
}

/// Remembers which limits already alerted, so each crossing alerts once.
#[derive(Default)]
pub struct Alerts {
    /// Kinds above ALERT_AT that have not fallen below REARM_AT yet.
    tripped: HashSet<String>,
    last_sent: HashMap<String, i64>,
    /// Models already reported as not fitting in VRAM (until they unload).
    spilled: HashSet<String>,
}

fn gb(n: u64) -> String {
    format!("{:.1} GB", n as f64 / 1024f64.powi(3))
}

impl Alerts {
    fn level(&mut self, kind: &str, used: u64, limit: u64, now: i64, title: &str, advice: &str, out: &mut Vec<Alert>) {
        if limit == 0 {
            return;
        }
        let share = used as f64 / limit as f64;
        if share < REARM_AT {
            self.tripped.remove(kind);
            return;
        }
        if share < ALERT_AT || self.tripped.contains(kind) {
            return;
        }
        self.tripped.insert(kind.to_string());
        if self.last_sent.get(kind).is_some_and(|t| now - t < COOLDOWN_SECS) {
            return;
        }
        self.last_sent.insert(kind.to_string(), now);
        out.push(Alert {
            t: now,
            kind: kind.into(),
            level: "warn",
            title: format!("{title} at {:.0} %", share * 100.0),
            body: format!("{} of {} in use. {advice}", gb(used), gb(limit)),
        });
    }

    /// New alerts for this sample (usually none).
    pub fn check(&mut self, s: &Sample) -> Vec<Alert> {
        let mut out = Vec::new();
        let biggest = s.programs.iter().max_by_key(|p| p.ram).map(|p| format!(" Biggest: {} ({}).", p.name, gb(p.ram))).unwrap_or_default();
        self.level("ram", s.ram_used, s.ram_total, s.t, "RAM", &format!("Windows will start using the page file and slow down.{biggest}"), &mut out);
        self.level(
            "commit",
            s.commit_used,
            s.commit_limit,
            s.t,
            "Memory limit (RAM + page file)",
            "When it is reached, programs crash or fail to start. Close something or unload a model.",
            &mut out,
        );
        if let Some(g) = s.main_gpu() {
            self.level("vram", g.used, g.total, s.t, &format!("VRAM on {}", g.name), "A model that does not fit spills into RAM and runs much slower.", &mut out);
        }
        let loaded: HashSet<String> = s.models.iter().map(|m| m.name.clone()).collect();
        self.spilled.retain(|m| loaded.contains(m));
        for m in &s.models {
            if m.size > 0 && m.vram < m.size && !self.spilled.contains(&m.name) {
                self.spilled.insert(m.name.clone());
                let on_gpu = m.vram as f64 / m.size as f64 * 100.0;
                out.push(Alert {
                    t: s.t,
                    kind: format!("spill:{}", m.name),
                    level: "warn",
                    title: format!("{} only {:.0} % on the GPU", m.name, on_gpu),
                    body: format!("{} of {} is in RAM and runs on the CPU (slow). Use a smaller or more quantized model, or unload others.", gb(m.size - m.vram), gb(m.size)),
                });
            }
        }
        out
    }
}

// ---------- history file ----------

pub fn history_file(dir: &Path) -> PathBuf {
    dir.join("memory-history.jsonl")
}

/// Minute records newer than `since`, oldest first. Broken lines are skipped.
pub fn read_history(path: &Path, since: i64) -> Vec<Point> {
    let Ok(f) = std::fs::File::open(path) else { return vec![] };
    std::io::BufReader::new(f)
        .lines()
        .map_while(Result::ok)
        .filter_map(|l| serde_json::from_str::<Point>(&l).ok())
        .filter(|p| p.t >= since)
        .collect()
}

pub fn append_history(path: &Path, p: &Point) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{}", serde_json::to_string(p).unwrap_or_default());
    }
}

/// Drops records older than KEEP_DAYS (run at start-up).
pub fn trim_history(path: &Path, now: i64) {
    let keep = read_history(path, now - KEEP_DAYS * 86400);
    let body: String = keep.iter().map(|p| serde_json::to_string(p).unwrap_or_default() + "\n").collect();
    let tmp = path.with_extension("jsonl.tmp");
    if std::fs::write(&tmp, body).is_ok() {
        let _ = std::fs::rename(&tmp, path);
    }
}

// ---------- Ollama (local HTTP only) ----------

/// Minimal HTTP/1.1 request to the local Ollama server; returns the body.
fn ollama_request(method: &str, path: &str, body: &str) -> Option<String> {
    let addr = OLLAMA.parse().ok()?;
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_millis(300)).ok()?;
    s.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {OLLAMA}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    s.write_all(req.as_bytes()).ok()?;
    let mut raw = Vec::new();
    s.read_to_end(&mut raw).ok()?;
    let text = String::from_utf8_lossy(&raw);
    let (head, rest) = text.split_once("\r\n\r\n")?;
    if !head.starts_with("HTTP/1.1 200") && !head.starts_with("HTTP/1.0 200") {
        return None;
    }
    Some(if head.to_ascii_lowercase().contains("transfer-encoding: chunked") { dechunk(rest) } else { rest.to_string() })
}

/// Joins an HTTP chunked body.
pub fn dechunk(body: &str) -> String {
    let mut out = String::new();
    let mut rest = body;
    while let Some((size, after)) = rest.split_once("\r\n") {
        let Ok(n) = usize::from_str_radix(size.trim(), 16) else { break };
        if n == 0 || after.len() < n {
            break;
        }
        out.push_str(&after[..n]);
        rest = after[n..].trim_start_matches("\r\n");
    }
    out
}

/// Parses Ollama's /api/ps answer.
pub fn parse_ps(json: &str) -> Vec<Model> {
    #[derive(Deserialize)]
    struct Ps {
        #[serde(default)]
        models: Vec<PsModel>,
    }
    #[derive(Deserialize)]
    struct PsModel {
        name: String,
        #[serde(default)]
        size: u64,
        #[serde(default)]
        size_vram: u64,
        #[serde(default)]
        expires_at: String,
    }
    serde_json::from_str::<Ps>(json)
        .map(|p| p.models.into_iter().map(|m| Model { name: m.name, size: m.size, vram: m.size_vram, expires: m.expires_at }).collect())
        .unwrap_or_default()
}

/// Loaded models, or None when Ollama is not running.
pub fn ollama_models() -> Option<Vec<Model>> {
    ollama_request("GET", "/api/ps", "").map(|b| parse_ps(&b))
}

/// Asks Ollama to unload a model now (keep_alive 0). Frees its VRAM and RAM.
pub fn unload_model(name: &str) -> Result<(), String> {
    let body = serde_json::json!({ "model": name, "keep_alive": 0 }).to_string();
    ollama_request("POST", "/api/generate", &body).map(|_| ()).ok_or_else(|| "Ollama did not answer".into())
}

// ---------- NVIDIA extras ----------

/// Parses `nvidia-smi --query-gpu=name,memory.total,memory.used,temperature.gpu,utilization.gpu
/// --format=csv,noheader,nounits` (MiB, °C, %).
pub fn parse_nvidia_smi(out: &str) -> Vec<Gpu> {
    out.lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split(',').map(|x| x.trim()).collect();
            if f.len() < 5 {
                return None;
            }
            let mib = |s: &str| s.parse::<u64>().ok().map(|v| v * 1024 * 1024);
            Some(Gpu { name: f[0].to_string(), total: mib(f[1])?, used: mib(f[2])?, temp: f[3].parse().ok(), load: f[4].parse().ok() })
        })
        .collect()
}

fn nvidia_smi() -> Vec<Gpu> {
    let mut cmd = std::process::Command::new("nvidia-smi");
    cmd.args(["--query-gpu=name,memory.total,memory.used,temperature.gpu,utilization.gpu", "--format=csv,noheader,nounits"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.output().ok().filter(|o| o.status.success()).map(|o| parse_nvidia_smi(&String::from_utf8_lossy(&o.stdout))).unwrap_or_default()
}

// ---------- commit charge ----------

/// Windows commit charge and limit (RAM + page file), straight from the kernel.
/// This is what runs out when programs fail with "out of memory".
#[cfg(windows)]
pub fn commit_charge() -> Option<(u64, u64)> {
    #[repr(C)]
    struct MemoryStatusEx {
        length: u32,
        memory_load: u32,
        total_phys: u64,
        avail_phys: u64,
        total_page_file: u64,
        avail_page_file: u64,
        total_virtual: u64,
        avail_virtual: u64,
        avail_extended_virtual: u64,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalMemoryStatusEx(buffer: *mut MemoryStatusEx) -> i32;
    }
    let mut m = MemoryStatusEx { length: std::mem::size_of::<MemoryStatusEx>() as u32, memory_load: 0, total_phys: 0, avail_phys: 0, total_page_file: 0, avail_page_file: 0, total_virtual: 0, avail_virtual: 0, avail_extended_virtual: 0 };
    // SAFETY: the struct matches MEMORYSTATUSEX and its length field is set.
    let ok = unsafe { GlobalMemoryStatusEx(&mut m) } != 0;
    ok.then(|| (m.total_page_file - m.avail_page_file, m.total_page_file))
}

#[cfg(not(windows))]
pub fn commit_charge() -> Option<(u64, u64)> {
    None
}

/// Keeps the biggest programs by total memory (RAM + VRAM) plus the top VRAM
/// consumers so GPU tooltips never drop a low-RAM, high-VRAM process.
pub fn top_programs(mut all: Vec<Program>, max_total: usize, max_vram: usize) -> Vec<Program> {
    all.sort_by(|a, b| (b.ram + b.vram).cmp(&(a.ram + a.vram)));
    let mut out: Vec<Program> = all.iter().take(max_total).cloned().collect();
    let mut seen: HashSet<String> = out.iter().map(|p| p.name.clone()).collect();
    let mut by_vram: Vec<Program> = all.into_iter().filter(|p| p.vram > 0).collect();
    by_vram.sort_by(|a, b| b.vram.cmp(&a.vram));
    for p in by_vram.into_iter().take(max_vram) {
        if seen.insert(p.name.clone()) {
            out.push(p);
        }
    }
    out
}

// ---------- sampler ----------

pub struct Sampler {
    sys: sysinfo::System,
    gpus: Option<sysinfo::Gpus>,
    disks: sysinfo::Disks,
    has_nvidia: bool,
    tick: u64,
    programs: Vec<Program>,
    models: Vec<Model>,
    ollama: bool,
}

impl Sampler {
    pub fn new() -> Self {
        let sys = sysinfo::System::new().expect("system information");
        let has_nvidia = !nvidia_smi().is_empty();
        Sampler {
            sys,
            gpus: sysinfo::Gpus::new_with_refreshed_list().ok(),
            disks: sysinfo::Disks::new_with_refreshed_list().unwrap_or_else(|_| sysinfo::Disks::new().expect("disks")),
            has_nvidia,
            tick: 0,
            programs: vec![],
            models: vec![],
            ollama: false,
        }
    }

    pub fn sample(&mut self, now: i64, elapsed_secs: f64) -> Sample {
        use sysinfo::{ProcessRefreshKind, ProcessesToUpdate};
        self.sys.refresh_memory();
        let ram_total = self.sys.total_memory();
        let ram_used = self.sys.used_memory();
        // Windows: the real commit charge. Elsewhere: RAM + swap.
        let (commit_used, commit_limit) = commit_charge().unwrap_or((ram_used + self.sys.used_swap(), ram_total + self.sys.total_swap()));

        // Programs and models change slower: every third sample.
        if self.tick % 3 == 0 {
            self.sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_memory().with_gpu_memory());
            let mut by_name: HashMap<String, Program> = HashMap::new();
            for (pid, p) in self.sys.processes() {
                let name = p.name().to_string_lossy().trim_end_matches(".exe").to_string();
                let e = by_name.entry(name.clone()).or_insert(Program { pid: pid.as_u32(), name, ram: 0, vram: 0 });
                e.ram += p.memory();
                e.vram += p.gpu_memory().unwrap_or(0);
            }
            self.programs = top_programs(by_name.into_values().collect(), 12, 6);
            match ollama_models() {
                Some(m) => {
                    self.models = m;
                    self.ollama = true;
                }
                None => {
                    self.models.clear();
                    self.ollama = false;
                }
            }
        }

        let mut gpus = if self.has_nvidia { nvidia_smi() } else { vec![] };
        if let Some(list) = self.gpus.as_mut() {
            list.refresh(false);
            let vram_by_programs: u64 = self.programs.iter().map(|p| p.vram).sum();
            for g in list.iter() {
                let name = g.model().unwrap_or("GPU").to_string();
                if gpus.iter().any(|n| name.contains(&n.name) || n.name.contains(&name)) {
                    continue; // already described by nvidia-smi
                }
                let total = g.total_memory().unwrap_or(0);
                if total < 512 * 1024 * 1024 {
                    continue; // integrated graphics with a token dedicated slice
                }
                gpus.push(Gpu { name, total, used: vram_by_programs.min(total), temp: None, load: g.usage() });
            }
        }

        self.disks.refresh(false);
        let disks = self
            .disks
            .iter()
            .map(|d| DiskRead {
                mount: d.mount_point().to_string_lossy().into_owned(),
                name: d.name().to_string_lossy().into_owned(),
                bytes_per_sec: if elapsed_secs > 0.0 { (d.usage().read_bytes as f64 / elapsed_secs) as u64 } else { 0 },
            })
            .collect();

        self.tick += 1;
        Sample { t: now, ram_used, ram_total, commit_used, commit_limit, gpus, disks, programs: self.programs.clone(), models: self.models.clone(), ollama: self.ollama }
    }
}

impl Default for Sampler {
    fn default() -> Self {
        Self::new()
    }
}

/// Live state shared with the commands.
#[derive(Default)]
pub struct Monitor {
    pub latest: Option<Sample>,
    pub live: VecDeque<Point>,
    pub minute: Vec<Point>,
    pub alerts: VecDeque<Alert>,
}

impl Monitor {
    /// Records a sample; returns the finished minute record when a minute closed.
    pub fn record(&mut self, s: Sample) -> Option<Point> {
        let p = s.point();
        self.live.push_back(p);
        while self.live.len() > LIVE_POINTS {
            self.live.pop_front();
        }
        let closed = match self.minute.first() {
            Some(first) if first.t / 60 != p.t / 60 => minute_record(&std::mem::take(&mut self.minute)),
            _ => None,
        };
        self.minute.push(p);
        self.latest = Some(s);
        closed
    }

    pub fn add_alerts(&mut self, list: &[Alert]) {
        for a in list {
            self.alerts.push_front(a.clone());
        }
        self.alerts.truncate(100);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const G: u64 = 1024 * 1024 * 1024;

    fn sample(t: i64, ram: u64, vram: u64) -> Sample {
        Sample {
            t,
            ram_used: ram,
            ram_total: 16 * G,
            commit_used: ram,
            commit_limit: 25 * G,
            gpus: vec![Gpu { name: "GTX".into(), total: 4 * G, used: vram, temp: None, load: None }, Gpu { name: "iGPU".into(), total: G, used: 0, temp: None, load: None }],
            ..Default::default()
        }
    }

    #[test]
    fn a_limit_alerts_once_per_crossing_with_hysteresis_and_cooldown() {
        let mut a = Alerts::default();
        assert!(a.check(&sample(0, 10 * G, 0)).is_empty(), "62 % is fine");
        let first = a.check(&sample(2, 15 * G, 0));
        assert_eq!(first.iter().map(|x| x.kind.as_str()).collect::<Vec<_>>(), vec!["ram"], "94 % alerts");
        assert!(a.check(&sample(4, 15 * G, 0)).is_empty(), "still high: no repeat");
        assert!(a.check(&sample(6, (14.0 * G as f64) as u64, 0)).is_empty(), "87.5 % is between the marks: still tripped");
        assert!(a.check(&sample(8, 12 * G, 0)).is_empty(), "75 %: re-armed");
        assert!(a.check(&sample(10, 15 * G, 0)).is_empty(), "crossed again but inside the cooldown");
        a.check(&sample(12, 12 * G, 0));
        assert_eq!(a.check(&sample(12 + COOLDOWN_SECS, 15 * G, 0)).len(), 1, "after the cooldown it alerts again");
    }

    #[test]
    fn vram_uses_the_dedicated_gpu() {
        let mut a = Alerts::default();
        let s = sample(0, 0, (3.8 * G as f64) as u64);
        assert_eq!(s.main_gpu().unwrap().name, "GTX");
        let got = a.check(&s);
        assert_eq!(got.len(), 1);
        assert!(got[0].title.starts_with("VRAM on GTX at 95"), "{}", got[0].title);
    }

    #[test]
    fn a_model_that_spills_into_ram_is_reported_once_per_load() {
        let mut a = Alerts::default();
        let mut s = sample(0, 0, 0);
        s.models = vec![Model { name: "llama3:8b".into(), size: 6 * G, vram: 3 * G, expires: String::new() }, Model { name: "tiny".into(), size: G, vram: G, expires: String::new() }];
        let got = a.check(&s);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].kind, "spill:llama3:8b");
        assert!(got[0].title.contains("50 %"));
        assert!(a.check(&s).is_empty(), "same load: no repeat");
        s.models.clear();
        a.check(&s);
        s.models = vec![Model { name: "llama3:8b".into(), size: 6 * G, vram: 3 * G, expires: String::new() }];
        assert_eq!(a.check(&s).len(), 1, "loaded again: reported again");
    }

    #[test]
    fn a_minute_record_keeps_averages_and_peaks() {
        let pts: Vec<Point> = [4u64, 8, 6].iter().enumerate().map(|(i, r)| sample(120 + i as i64 * 2, r * G, G).point()).collect();
        let m = minute_record(&pts).unwrap();
        assert_eq!((m.t, m.ram, m.ram_max, m.vram_total), (120, 6 * G, 8 * G, 4 * G));
        assert!(minute_record(&[]).is_none());
    }

    #[test]
    fn the_monitor_closes_a_minute_when_the_next_starts() {
        let mut m = Monitor::default();
        assert!(m.record(sample(60, G, 0)).is_none());
        assert!(m.record(sample(118, 3 * G, 0)).is_none());
        let closed = m.record(sample(120, 5 * G, 0)).unwrap();
        assert_eq!((closed.t, closed.ram, closed.ram_max), (60, 2 * G, 3 * G));
        assert_eq!(m.live.len(), 3);
    }

    #[test]
    fn history_round_trips_and_trims_old_records() {
        let dir = std::env::temp_dir().join(format!("xt-mem-{}", std::process::id()));
        let f = history_file(&dir);
        let day = 86400;
        append_history(&f, &Point { t: 10 * day, ram: 1, ..Default::default() });
        append_history(&f, &Point { t: 20 * day, ram: 2, ..Default::default() });
        std::fs::OpenOptions::new().append(true).open(&f).unwrap().write_all(b"not json\n").unwrap();
        assert_eq!(read_history(&f, 0).len(), 2, "broken line skipped");
        trim_history(&f, 20 * day);
        assert_eq!(read_history(&f, 0).iter().map(|p| p.ram).collect::<Vec<_>>(), vec![2], "older than 7 days dropped");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn the_commit_charge_is_read_from_windows() {
        let (used, limit) = commit_charge().unwrap();
        assert!(used > 0 && used <= limit);
    }

    #[test]
    fn ollama_and_nvidia_answers_are_parsed() {
        let ps = r#"{"models":[{"name":"qwen2.5:7b","size":5000,"size_vram":3000,"expires_at":"2026-12-11T18:00:00Z","digest":"x"}]}"#;
        assert_eq!(parse_ps(ps), vec![Model { name: "qwen2.5:7b".into(), size: 5000, vram: 3000, expires: "2026-12-11T18:00:00Z".into() }]);
        assert!(parse_ps("{}").is_empty());
        assert_eq!(dechunk("5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n"), "hello world");
        let g = parse_nvidia_smi("NVIDIA GeForce GTX 1650, 4096, 365, 78, 2\n");
        assert_eq!(g, vec![Gpu { name: "NVIDIA GeForce GTX 1650".into(), total: 4 * G, used: 365 * 1024 * 1024, temp: Some(78.0), load: Some(2.0) }]);
        assert!(parse_nvidia_smi("garbage").is_empty());
    }

    #[test]
    fn top_programs_always_keeps_top_vram_consumers() {
        let mut all: Vec<Program> = (0..15).map(|i| Program { pid: i, name: format!("ram{i}"), ram: (20 - i as u64) * G, vram: 0 }).collect();
        all.push(Program { pid: 99, name: "gpu-worker".into(), ram: 50 * 1024 * 1024, vram: 3 * G });
        let picked = top_programs(all, 12, 6);
        assert!(picked.iter().any(|p| p.name == "gpu-worker"), "low-RAM high-VRAM process kept");
        assert_eq!(picked.len(), 13);
    }
}
