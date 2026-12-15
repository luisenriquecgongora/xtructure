# Architecture

XTRUCTURE is a Tauri v2 app: a Rust backend that scans the disk, and a React UI that
draws the result. The backend only **reads** the disk.

## Colour legend

| Colour | Meaning | Mermaid class |
| :--- | :--- | :--- |
| Blue | Our code: UI and backend | `classDef ours fill:#dbeafe,stroke:#2563eb,color:#1e3a8a` |
| Purple | Inputs: user actions, the disk | `classDef input fill:#ede9fe,stroke:#7c3aed,color:#3b0764` |
| Yellow | Checks and decisions | `classDef gate fill:#fef9c3,stroke:#ca8a04,color:#713f12` |
| Green | Outputs and stored results | `classDef output fill:#dcfce7,stroke:#16a34a,color:#14532d` |
| Grey | External systems we do not own | `classDef external fill:#f3f4f6,stroke:#6b7280,color:#374151` |

## Parts and data flow

```mermaid
flowchart LR
    user["Pick a drive or folder"]:::input --> ui["React UI<br/>src/App.tsx"]:::ours
    ui -->|start_scan| main["Tauri commands<br/>src-tauri/src/main.rs"]:::ours
    main --> scan["Parallel scan<br/>src-tauri/src/scan.rs"]:::ours
    disk["Disk (read only)"]:::input --> scan
    scan --> kind{"link? cloud-only?<br/>big file?"}:::gate
    kind --> tree["Folder tree in memory<br/>DirNode arena"]:::output
    main -.scan-progress every 200 ms.-> ui
    main -.scan-snapshot every 1.5 s.-> ui
    tree --> cache[("scans/*.json + .prev.json<br/>per-drive cache")]:::output
    tree --> ins["Views<br/>src-tauri/src/insights.rs"]:::ours
    ins -->|scan-done: summary, diff, top 10| ui
    ui -->|folder / search / peek_folder| ins
    ui --> tm["Treemap layout<br/>src/treemap.ts"]:::ours
    ui -->|reveal| fm["Explorer / Finder"]:::external
    ui -->|city id| ins
    sampler["Memory sampler thread<br/>monitor.rs, every 2 s"]:::ours -->|memory-sample| ui
    sampler -->|minute records| hist[("memory-history.jsonl<br/>7 days, app data")]:::output
    sampler -->|alerts| notif["Windows notifications"]:::external
    sampler -->|/api/ps, unload| ollama["Ollama on 127.0.0.1"]:::external
    ui --> engine["10-Piston Steam Engine<br/>src/engine.ts, MemoryEngineView.tsx"]:::ours
    ui --> recs["Recommendations<br/>src/recommendations.ts"]:::ours
    ui -->|find_cleanup / clean| clean["Cleanup advisor<br/>cleanup.rs"]:::ours
    clean -->|ticked items only| bin["Recycle Bin"]:::external
    ui --> city["City layout<br/>src/city.ts"]:::ours
    ui -->|open_mini / expand_main| mini["Mini bar<br/>src/Mini.tsx"]:::ours
    main -.scan-started / scan-done.-> mini
    classDef ours fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef input fill:#ede9fe,stroke:#7c3aed,color:#3b0764
    classDef gate fill:#fef9c3,stroke:#ca8a04,color:#713f12
    classDef output fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef external fill:#f3f4f6,stroke:#6b7280,color:#374151
```

## Parts

| Part | Files | How it works |
| :--- | :--- | :--- |
| Scan & cache | `src-tauri/src/scan.rs` | One worker per CPU (2–16) takes folders from a shared queue, lists each with `read_dir` (on Windows the size and attributes come from the listing itself), and pushes subfolders back on the queue. Folders are nodes in one `Vec<DirNode>`; `roll_up` adds totals in one backward pass. During a full scan, `run_with_snapshots` emits live progressive `scan-snapshot` updates every 1.5 s so the 3D City grows in real time. Completed scans are cached in memory and persisted per drive under `<app_data>/scans/*.json` (rotating the prior scan to `.prev.json` for `growth_diff`). Files ≥ 1 MB are kept by name; symlinks/junctions are skipped; online-only cloud placeholders are reported separately as `cloud_bytes`. |
| Views & search | `src-tauri/src/insights.rs` | `folder_view(id)` returns child folders, big files, small-file sum, and breadcrumb trail; `heavy_folders` picks the top 10 non-overlapping heavy folders; `search_scan` performs instant multi-token filename/folder search across the in-memory tree (`Ctrl+K`); `growth_diff` compares the current scan against the previous snapshot ("What Changed"); `peek_folder` reads one directory level on demand so uncached drives open immediately without waiting for a full scan. |
| Commands | `src-tauri/src/main.rs` | `xtructure --scan <folder>` scans without a window and prints the summary as JSON. Exposes `list_volumes` (filtering macOS `/System/Volumes/*`), `home_folder`, `start_scan`, `open_cached_scan`, `cached_roots`, `peek_folder`, `search_scan`, `growth_diff`, `cancel_scan`, `scan_summary`, `folder`, `city`, and `reveal` (Explorer `/select`, Finder `open -R`, or `xdg-open`). |
| Treemap | `src/treemap.ts`, `src/TreemapView.tsx` | Squarified layout (Bruls, Huizing & van Wijk 2000): blocks are as square as possible so small ones stay readable. At most 80 blocks are drawn; the rest fold into one "N more items" block. Folders are blue; files are coloured by type family (`src/format.ts`). |
| Screen & recommendations | `src/App.tsx`, `src/recommendations.ts`, `src/RecommendationsCard.tsx`, `src/styles.css`, `src/Logo.tsx` | Top-level tabs separate **Storage**, **Memory & GPU** (showing live RAM % · GPU % pills), and **Clean up**. Storage defaults to an instant **This PC** whole-computer 3D City / 2D Map (`buildSystemCity`) with `← This PC` return navigation; clicking a drive opens its cached snapshot immediately or launches instant on-demand folder browsing (`PeekBrowser`) with an optional live progressive deep scan. A read-only **Recommendations** card sits at the top of the right rail in both Storage and Memory & GPU. |
| City view | `src/city.ts`, `src/CityView.tsx`, `src-tauri/src/insights.rs` (`city_view`) | Isometric 3D city canvas (up to 36 districts × 24 buildings; footprint ∝ size, height ∝ √size). Recent folders (< 7 days) get scaffolding and a crane; untouched (> 1 year) folders look weathered. Single-click selects a building and pins the bottom inspector bar (`Open folder`, `Explorer`/`Finder`); double-click enters the folder; drag pans (`6 px` threshold); wheel zooms around the pointer; live progressive snapshots update buildings in place without resetting the user's pan/zoom camera. |
| Mini bar | `src/Mini.tsx`, `src-tauri/src/main.rs` (`open_mini`, `apply_thin_popup_rect`, `dock_mini`, `show_mini_menu`, `set_mini_width`, `set_mini_height`, `dock_rect`, `appbar`, `expand_main`, `rescan`) | An ultra-thin (`20 px` default, `16–240 px` vertical; `24 px` tall horizontal), always-on-top bar (`decorations(false)`, `shadow(false)`, `resizable(false)`, plus `apply_thin_popup_rect` on Windows which strips tao's `WS_OVERLAPPEDWINDOW` to `WS_POPUP` after `show()`). Right-clicking anywhere opens a native OS context menu (`show_mini_menu`) to dock Left, Right, Top or Bottom (switching automatically between vertical and horizontal layout), stretch **Full Height / Full Width**, toggle **Reserve Screen Space (No Overlap)** via Windows `SHAppBarMessage` (automatically unregistered on expand/hide/exit), toggle thin/wide, or open Storage / Memory. Placement is saved in `mini.json` and clamped to the monitor work area. Displays live RAM, GPU VRAM and MAX meters (percent plus compact GB/MB readouts and breakdown tooltips), free space per drive, top 3 folders, and pinned Rescan / Expand buttons. |
| Cleanup advisor | `src-tauri/src/cleanup.rs`, `src/cleanup.ts`, `src/CleanupView.tsx` | Finds reclaimable caches (npm, Yarn, pnpm, uv, pip, Cargo, PyTorch, NuGet, Gradle, Hugging Face, CapCut, Ollama models with warning, macOS Xcode DerivedData / Homebrew), temp items older than a day, and project build output (`node_modules`, `target`, `.venv`, `.next`), plus read-only **Guided optimizations** for WSL2/Docker `.vhdx`, macOS `Docker.raw`, and `WinSxS` with copyable commands. Nothing is pre-ticked; confirmed items move to the Recycle Bin / Trash via `trash` (never permanently deleted). |
| Memory monitor & Steam Engine | `src-tauri/src/monitor.rs`, `src/memory.ts`, `src/engine.ts`, `src/MemoryEngineView.tsx`, `src/tanks.ts`, `src/MemoryTanksView.tsx`, `src/MemoryView.tsx` | Background sampler thread (every 2 s) reads RAM, commit charge/limit, GPU VRAM/temp/load, disk read speeds, top RAM+VRAM programs (`top_programs`), and local Ollama model GPU/RAM split (`127.0.0.1:11434`), appending 1-minute history to `memory-history.jsonl` (7 days) and alerting at 90 %. The default **10-Piston Steam Engine Room** (`MemoryEngineView`) renders RAM, GPU VRAM, and Memory Limit as 10-cylinder cutaway steam engines (10% per piston) whose flywheel RPM, piston speed, exhaust steam puffs, and thermal glow scale with usage and GPU compute load; users can also toggle to classic **Gauges** or **Tanks**. |
| Field Guide & Wiki | `src/guide.ts`, `src/GuideView.tsx`, `docs/GUIDE.md`, `docs/wiki/*.md`, `.github/workflows/sync-wiki.yml` | Searchable offline Field Guide built into the app (`📖 Guide` tab, `F1` shortcut, and Mini Bar right-click menu) explaining every visual metaphor, color, metric, and safety guarantee. Paired with `docs/GUIDE.md` and `docs/wiki/*.md`, which automatically mirrors to the repository's GitHub Wiki on push to `main`. |
