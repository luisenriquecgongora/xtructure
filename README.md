# XTRUCTURE

**Turn your disk into a city: see what fills it, and safely clean what comes back on its own.**

XTRUCTURE is a free, source-available desktop app for Windows (macOS next). It scans a
drive or folder and shows it as a game-style city: every folder is a building, bigger
means taller, and folders changed this week are construction sites with cranes. It points
at the **top 10 places where the space actually is**, not just "C:\Users is big", and
lists caches and build output you can send to the Recycle Bin.

> 📖 **New to XTRUCTURE?** Read the **[Field Guide](docs/GUIDE.md)** or the **[GitHub Wiki](https://github.com/luisenriquecgongora/xtructure/wiki)** — or press **`F1`** inside the app for the built-in offline guide. See [docs/RESEARCH.md](docs/RESEARCH.md) for the state of the art and roadmap.

## Download
- **Windows**: [XTRUCTURE-windows-x64-setup.exe](https://pub-fb9de4da4f48439ebb34b3795d05ab11.r2.dev/xtructure/latest/XTRUCTURE-windows-x64-setup.exe)
- **macOS** (Apple Silicon and Intel): [XTRUCTURE-macos-universal.dmg](https://pub-fb9de4da4f48439ebb34b3795d05ab11.r2.dev/xtructure/latest/XTRUCTURE-macos-universal.dmg)

Every version is also on the [Releases page](https://github.com/luisenriquecgongora/xtructure/releases).
The installers are not signed yet, so Windows SmartScreen and macOS Gatekeeper ask you to confirm
the first time (macOS: right-click the app, then Open).

## What it does today
- **Fast, read-only scan** of a drive or any folder, using every CPU core. Nothing on disk is
  changed. Symlinks and junctions are not followed, so nothing is counted twice.
- **Treemap** of the open folder: folders in blue, big files coloured by type (video,
  audio, images, archives and installers, code and build output, programs, disk images and
  databases, documents). Click a folder to go in; right-click anything to show it in Explorer.
- **Top 10 · where the space is**: the biggest folders whose space is spread over their own
  contents rather than one child folder, never listing a folder and its parent.
- **Biggest files**, **by file type**, and **by last change** (30 days, 6 months, a year, older).
- **City view & This PC overview** (opens by default): opens immediately to **This PC (All Drives)**. Folders are districts, their contents are buildings (bigger = wider and taller, with floors). Folders changed this week are construction sites with cranes; data untouched for a year looks weathered. Single-click inspects, double-click enters, drag pans, scroll zooms, `Backspace` steps up, and live scans stream into the 3D City every 1.5 s without resetting your camera.
- **Instant browse, persistent cache & What Changed**: uncached drives open instantly in on-demand folder browse mode; scanned drives cache locally for instant reopening, support `Ctrl+K` instant search, and diff against the previous scan (**What Changed**).
- **Clean up & Guided optimizations**: lists download caches (`npm`, `Yarn`, `pnpm`, `uv`, `pip`, `Cargo`, `PyTorch`, `NuGet`, `Gradle`, `Hugging Face`, `CapCut`, macOS `Xcode DerivedData` & `Homebrew`), old temp files, and project build output (`node_modules`, Rust `target`, `.venv`, `.next`) plus read-only guided advisories (`WSL2`/`Docker .vhdx`, macOS `Docker.raw`, `WinSxS`). Nothing is pre-ticked; confirmed items move strictly to the Recycle Bin / Trash.
- **Memory & 10-Piston Steam Engine**: live RAM, GPU VRAM and Memory Limit (RAM + page file) visualized as three 10-cylinder cutaway steam engines (`10%` per piston, flywheel RPM & exhaust steam scaling with load, redline at 90%, plus Gauges and Tanks views), 7-day history, local Ollama model GPU/RAM split with 1-click **Unload**, and live **Recommendations** rail.
- **Ultra-thin `20 px` Mini Bar**: always-on-top telemetry strip with RAM/GPU/MAX percentages + compact GB/MB readouts, "why" breakdown tooltips, right-click **Dock Left / Right / Top / Bottom**, **Full Height / Width**, and Windows **Reserve Screen Space (AppBar)** so maximized windows never overlap it.
- **Built-in offline Field Guide (`F1` / `📖 Guide`)**: searchable in-app wiki explaining every visual, color, piston, building, and safety guarantee — synced with [docs/GUIDE.md](docs/GUIDE.md) and the [GitHub Wiki](https://github.com/luisenriquecgongora/xtructure/wiki).
- **Online-only cloud files** (OneDrive / Google Drive placeholders) are counted apart: they
  look local but take no space on this disk.

## Roadmap
1. **Scan, treemap, top 10**: done.
2. **History**: a snapshot per scan in SQLite; growth chart; "what grew this week".
3. **Cleanup advisor** (started: caches, temp files, project build output): rules for known reclaimable space (build folders of idle projects,
   package-manager caches, temp files, Windows component store, old installers), each with
   its size, risk and exact command; preview first, Recycle Bin only, never automatic.
4. **Speed and memory**: NTFS MFT fast scan when run as administrator, scheduled scans, live
   RAM/CPU by program recorded next to disk history.
5. **macOS** and signed releases on GitHub.

## Build from source
Requirements: Node 20+, Rust (stable), and the [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
npm install
npm run tauri dev        # run the app
npm test                 # UI tests
python scripts/verify.py # everything CI runs
```

## Contributing
Read [AGENTS.md](AGENTS.md) (conventions) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
(how it fits together). Pull requests welcome.

## License
[PolyForm Shield 1.0.0](LICENSE): you may use, study, change and share XTRUCTURE, for
personal or business use, but not to build a product that competes with it. It is
source-available rather than OSI open source.
