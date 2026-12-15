# 🧹 Recommendations, What Changed & Safe Cleanup

## Product Safety Guarantees
- **Read-only by default:** Scanning never alters files on disk.
- **Zero telemetry:** Scan snapshots and 7-day memory history stay strictly on your machine (the only network call is local `127.0.0.1:11434` for Ollama).
- **No symlink double-counting:** Symlinks and junctions are skipped.
- **Online-only cloud files:** OneDrive / Google Drive placeholders are reported separately because they take `0 bytes` locally.

## Recommendations & What Changed
- **✨ Recommendations:** Live right-hand rail in both Storage and Memory & GPU surfacing VRAM-spilling models, tight drives, offload targets, and stale folders.
- **📈 What Changed:** Compares your newest scan against the previous snapshot (`.prev.json`) to highlight growing (`▲`) and shrinking (`▼`) folders.

## Safe Cleanup vs. Guided Optimizations
- **🧹 Clean up:** Finds reclaimable caches (`npm`, `Yarn`, `pnpm`, `uv`, `pip`, `Cargo`, `PyTorch`, `NuGet`, `Gradle`, `Hugging Face`, `CapCut`, macOS `Xcode DerivedData` & `Homebrew`), old temp files, and build directories (`node_modules`, `target`, `.venv`, `.next`). Nothing is pre-ticked, risky targets (`target/release/*.exe`, Ollama models) carry warnings, and confirmed items move strictly to the **Recycle Bin / Trash**.
- **🛠 Guided optimizations:** Detects oversized `WSL2`/`Docker .vhdx`, macOS `Docker.raw`, and `WinSxS` and provides copyable terminal commands without altering them automatically.

## Keyboard & Mouse Shortcuts
| Control | Where | Action |
| :--- | :--- | :--- |
| **`F1`** | Anywhere | Toggle in-app Field Guide / Wiki |
| **`Ctrl + K` / `⌘ + K`** | Storage | Focus instant in-memory search |
| **Single-click** | 3D City | Select building & pin inspector bar |
| **Double-click** | 3D City | Enter folder district or subfolder |
| **Drag / Scroll** | 3D City | Pan / zoom around pointer |
| **`Backspace`** | Storage / 3D City | Go up one level (or back to This PC) |
| **Right-click** | Files & folders | Reveal in Explorer / Finder |
| **Right-click** | Mini Bar | Open Dock & AppBar menu |
