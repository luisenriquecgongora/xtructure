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
    tree --> ins["Views<br/>src-tauri/src/insights.rs"]:::ours
    ins -->|scan-done: summary, top 10| ui
    ui -->|folder id| ins
    ui --> tm["Treemap layout<br/>src/treemap.ts"]:::ours
    ui -->|reveal| fm["Explorer / Finder"]:::external
    ui -->|city id| ins
    sampler["Memory sampler thread<br/>monitor.rs, every 2 s"]:::ours -->|memory-sample| ui
    sampler -->|minute records| hist[("memory-history.jsonl<br/>7 days, app data")]:::output
    sampler -->|alerts| notif["Windows notifications"]:::external
    sampler -->|/api/ps, unload| ollama["Ollama on 127.0.0.1"]:::external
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
| Scan | `src-tauri/src/scan.rs` | One worker per CPU (2–16) takes folders from a shared queue, lists each with `read_dir` (on Windows the size and attributes come from the listing itself, so no extra disk read per file), and pushes subfolders back on the queue. Folders are nodes in one `Vec<DirNode>`; a child is always created after its parent, so `roll_up` adds totals in one backward pass. Files of at least 1 MB are kept by name; smaller ones are summed per folder, which keeps a 3-million-file drive small in memory. Symlinks and junctions are skipped. Files with the offline / recall-on-access attributes are online-only cloud placeholders: summed as `cloud_bytes`, not as size. Per-worker stats (biggest 50 files, bytes per extension, bytes per age bucket) are merged at the end. Cancel sets a flag every worker checks. |
| Views | `src-tauri/src/insights.rs` | `folder_view(id)`: a folder's child folders (biggest first), its big files, the sum of its small files, and its trail back to the scan root. `heavy_folders`: a folder is *heavy* when its biggest child folder holds less than 60 % of it (so the space is spread over its own contents, not just passed down from one child) and it holds at most 8 % of the whole scan (broader folders, like a home folder spread over AppData, Music and code, are opened rather than listed); the top 10 are the biggest heavy folders that do not contain one another. `summary`: totals, top 10, top 20 files, top 12 extensions, age buckets. |
| Commands | `src-tauri/src/main.rs` | `xtructure --scan <folder>` scans without a window and prints the summary as JSON. `list_volumes` (sysinfo), `home_folder`, `start_scan` (background thread; a ticker emits `scan-progress` every 200 ms; `scan-done` carries the summary; a newer scan replaces an older one), `cancel_scan`, `scan_summary`, `folder`, `reveal` (Explorer `/select`, Finder `open -R`, or `xdg-open`). |
| Treemap | `src/treemap.ts`, `src/TreemapView.tsx` | Squarified layout (Bruls, Huizing & van Wijk 2000): blocks are as square as possible so small ones stay readable. At most 80 blocks are drawn; the rest fold into one "N more items" block. Folders are blue; files are coloured by type family (`src/format.ts`). |
| Screen | `src/App.tsx`, `src/styles.css`, `src/Logo.tsx` | Game-style look: dark night-sky theme, bold condensed type (Bahnschrift, built into Windows), raised buttons that press down, framed cards, the tower crane logo. The start screen ("Choose your map") lists each drive as a card with a storage bar. Left: trail, folder size and list with bars. Centre: the City view by default (saved per computer under `xtructure.view.v2`), or the Map (treemap) and legend. Right: scan totals, Top 10, biggest files, by type, by last change. Right-click any folder or file shows it in the file manager. |
| City view | `src/city.ts`, `src/CityView.tsx`, `src-tauri/src/insights.rs` (`city_view`) | The open folder as an isometric city on a canvas. `city_view` returns up to 36 child folders (districts), each with up to 24 buildings (its child folders and big files; the rest summed into one "Everything else" block). `layoutCity` lays districts out with the same squarified algorithm as the treemap, leaves streets between them, and lays buildings out inside each district: footprint ∝ size, height ∝ √size (tallest = 260 units), one floor every 9 units. Folders changed in the last 7 days get scaffolding and a crane ("under construction"); data untouched for a year is drawn faded ("weathered"). Drawn back to front (painter's order); `hitTest` finds the building under the pointer from its six-corner silhouette. Drag pans, the wheel zooms around the pointer, a click enters a building or district, Backspace or "Up a level" goes back; the HUD shows LEVEL n (folder depth). |
| Mini bar | `src/Mini.tsx`, `src-tauri/src/main.rs` (`open_mini`, `apply_thin_popup_rect`, `set_mini_width`, `mini_bar_rect`, `expand_main`, `rescan`) | A thin, tall always-on-top column on the right edge of the screen (window label `mini`, same `index.html`; `main.tsx` picks the view by label; `decorations(false)`, `shadow(false)`, `resizable(false)`, plus `apply_thin_popup_rect` on Windows which strips tao's `WS_OVERLAPPEDWINDOW` to `WS_POPUP` after `show()` so Windows does not clamp width to `SM_CXMIN` = 132–136 px): 34 px wide by default (`MINI_BAR_WIDTH`; sizes as number over unit). Dragging its left or right edge calls `set_mini_width` programmatically (28–240 px, double-click toggles 34 / 148 px); from 90 px a container query shows folder names. The grip at the top drags it anywhere. Placement is saved in `mini.json` (versioned so older 117–136 px clamped files reset to 34 px) and clamped by `clamp_place` (tested). XTRUCTURE starts as the mini bar: the main window is hidden in `tauri.conf.json` and shown by Expand (`expand_main`), or if the bar cannot open. Top to bottom: live RAM, GPU VRAM and MAX (commit) meters with "why" breakdown tooltips (top apps, loaded models, compute load and temperature; clicking a meter opens the Memory view directly), free space per drive, the last scan's top 3 (click shows it in Explorer), how many changed this week, Rescan, and Expand. |
| Cleanup advisor | `src-tauri/src/cleanup.rs`, `src/cleanup.ts`, `src/CleanupView.tsx` | Finds space that comes back on its own: known download caches under the home folder (npm, Yarn, uv, pip, Cargo, Hugging Face, CapCut), temp items older than a day (never Claude's working folder), and project build output found in the last scan (`node_modules` next to `package.json`, `target` next to `Cargo.toml`, `.venv` with `pyvenv.cfg`, `.next`; nested ones are not listed twice). Items untouched for 30 days are marked; a `target` that holds built programs (`release/*.exe`) carries a warning, because an installed app may run from there. Nothing is pre-ticked. After an in-app confirm that lists every item, `clean` moves exactly those paths, and only paths `find_cleanup` offered, to the Recycle Bin with the `trash` crate (`FOF_ALLOWUNDO`, `FOF_NO_UI`: an item Windows cannot recycle is skipped and reported, never deleted). `xtructure --scan <folder> --cleanup` prints the list without removing anything. |
| Memory monitor | `src-tauri/src/monitor.rs`, `src/memory.ts`, `src/MemoryView.tsx`, `src/Mini.tsx`, `src/App.tsx` | A thread started at launch samples every 2 s. It reads RAM, the Windows commit charge and limit (RAM + page file, from `GlobalMemoryStatusEx`; when it is full, programs crash), VRAM per GPU (`nvidia-smi` for used, temperature and load when present, otherwise the sum of per-process GPU memory from `sysinfo`), read speed per disk, the biggest programs (keeping top RAM+VRAM plus top VRAM consumers via `top_programs`) and the models Ollama has loaded with their `size_vram` (local HTTP to 127.0.0.1:11434 only). The last hour stays in memory; one-minute averages and peaks are appended to `memory-history.jsonl` in the app data folder and trimmed to 7 days at start-up. `Alerts` fires a Windows notification when RAM, the commit limit or VRAM reach 90 % (again only after falling under 85 %, at most every 10 min per kind) and when a loaded model does not fit in VRAM (once per load). Live RAM & GPU stats appear directly in the full window (header pills on the Memory button plus a Live RAM & GPU card on the Welcome screen and right sidebar) as well as on the dedicated Memory screen (with `?` `<Tip />` explanations, 7-day history chart, model Unload and alert log). `xtructure --memory` prints one sample. |
