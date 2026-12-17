# XTRUCTURE Field Guide & Wiki

Plain-English reference for every visual metaphor, metric, color, and safety rule in **XTRUCTURE**.
You can also read this guide **100% offline inside the app** by clicking **📖 Guide** in the top bar, pressing **`F1`**, or right-clicking the Mini Bar → **Open Field Guide (Wiki)**.

```mermaid
flowchart LR
    mini["📏 20 px Mini Bar<br/>Always-on-top telemetry"]:::ours --> mem["⚙ 10-Piston Steam Engine<br/>RAM · GPU VRAM · Limit"]:::ours
    mini --> stor["🏙 3D City & ▦ 2D Map<br/>This PC · Cache · Live Scan"]:::ours
    stor --> clean["🧹 Clean up & Advisories<br/>Recycle Bin only"]:::gate
    mem --> recs["✨ Recommendations<br/>Read-only action rail"]:::output
    stor --> recs
    classDef ours fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef gate fill:#fef9c3,stroke:#ca8a04,color:#713f12
    classDef output fill:#dcfce7,stroke:#16a34a,color:#14532d
```

---

## 1. ⚙ 10-Piston Steam Engine (Memory & GPU)

XTRUCTURE models **RAM**, **GPU VRAM**, and **Memory Limit** as three live cutaway steam engines so you can spot pressure at a glance.

| Engine | What it measures | Why it matters |
| :--- | :--- | :--- |
| **RAM** | Physical system memory used by running apps | Above 85–90%, the OS swaps data to disk (page file) and apps feel slow. |
| **GPU VRAM** | Dedicated graphics card memory (not GPU compute speed) | Holds local AI models (Ollama), 3D/game textures, browsers, and desktop rendering. |
| **Memory Limit** | Windows commit charge (RAM + page file) | When this hits 100%, programs fail to allocate memory or crash. |

### How to read the engine
- **10 pistons = 10% per cylinder:** At `70%`, **7 of 10 pistons** actively pump in a staggered crankshaft wave while **3 rest parked** at idle.
- **Flywheel RPM & exhaust steam:** Higher usage, GPU compute load (`%`), and GPU temperature (`°C`) spin the brass flywheel faster and puff denser steam from the exhaust nozzles.
- **Thermal color shift:**
  - **Cool Cyan (`0–69%`):** Healthy headroom, calm motion.
  - **Warm Amber (`70–89%`):** Heavy load, faster crankshaft, warm steam.
  - **Redline (`90–100%`, cylinders 9–10):** Dashed redline zone; triggers an OS notification.
- **⚠ Steam overflow banner:** Appears whenever a local Ollama AI model is bigger than GPU VRAM and spills into slower system RAM (CPU). Click **Unload** to free memory immediately.
- **View switcher:** Toggle between **⚙ Steam Engine**, **📊 Gauges**, and **🧪 Tanks** anytime in the Memory header.

---

## 2. 🏙 3D City & ▦ 2D Map (Storage)

Storage opens directly to **This PC (All Drives)** with zero waiting.

### Reading the 3D City
| Visual element | What it represents |
| :--- | :--- |
| **District** | A top-level folder inside the currently open directory, separated by streets. |
| **Building width / footprint** | Proportional to the folder or file's size on disk. |
| **Building height & floors** | Scales with `√size` (one floor every 9 units) so heavy folders stand out cleanly. |
| **Construction cranes & scaffolding** | **Under construction** — modified within the last 7 days (active growth). |
| **Weathered / faded tower** | Untouched for **over 1 year** — good candidate for archiving or cleanup. |
| **"Everything else" block** | Small items beyond the top 24 in a district rolled into one block so the city stays readable. |

### Reading the 2D Map (Treemap)
Switch to **▦ 2D Map** in the Storage header to view flat rectangles whose exact area equals disk usage:
- **Blue:** Folders
- **Pink / Rose:** Video & Audio
- **Amber / Gold:** Archives, installers & VM disk images
- **Purple:** Code, build artifacts & programs
- **Teal / Green:** Images & documents

### Instant browse (`📁`), Cached (`⚡`) & Live Progressive 3D City
- **⚡ Cached drives** open in milliseconds from your saved local snapshot.
- **📁 Uncached drives** open immediately in **on-demand browse mode** (single folder level) so you can explore right away without waiting for a full scan.
- When you start a deep scan, **live progressive snapshots** stream into the 3D City every **1.5 seconds** without resetting your pan or zoom camera.
- Use **← This PC** anytime to return to all drives, or press **`Ctrl + K` / `⌘ + K`** to search every file and folder in the active scan.

---

## 3. 📏 Ultra-Thin Mini Bar & Docking

XTRUCTURE starts as a **`20 px`** always-on-top telemetry strip clamped inside your screen's work area.

- **Meters:** Compact percentage + tiny GB/MB readouts for **RAM**, **GPU**, and **MAX** (Memory Limit), plus free space per drive and pinned **↻ Rescan** / **– Minimize** / **⤢ Expand** buttons. **–** (or right-click → **Minimize to Taskbar**) hides the bar and frees its screen edge; click XTRUCTURE on the taskbar to bring it back where it was.
- **Hover tooltips:** Hover any meter for a "why" breakdown listing top apps, GPU temperature/compute load, and loaded Ollama models.
- **Right-click Dock Menu:**
  - **Dock Left / Right / Top / Bottom** (automatically switches between vertical strip and horizontal bar)
  - **Full Height / Full Width**
  - **Reserve Screen Space (No Overlap)** *(Windows)* — uses `SHAppBarMessage` so maximized windows never cover the bar (automatically unregistered when you expand or quit)
  - **Toggle Thin / Wide**, **Open Full Window**, **Open Memory & GPU**, **Open Field Guide (Wiki)**
- **Resize:** Drag the inner edge to widen the bar (showing folder & app names), or double-click the edge to snap between `20 px` and wide mode.

---

## 4. ✨ Recommendations, 📈 What Changed & 🧹 Safe Cleanup

- **Read-only guarantee:** Scanning never modifies disk, skips symlinks/junctions (no double counting), and sends zero telemetry off your machine.
- **Online-only cloud files:** OneDrive / Google Drive placeholders are reported separately because they take `0 bytes` on local disk.
- **✨ Recommendations:** Live right-hand rail in both **Storage** and **Memory & GPU** highlighting VRAM-spilling models, tight drives, offload targets, and stale folders.
- **📈 What Changed:** Automatically diffs your latest scan against the prior cached snapshot (`.prev.json`) to show which folders grew (`▲`) or shrank (`▼`).
- **🧹 Clean up:** Lists reclaimable caches (`npm`, `Yarn`, `pnpm`, `uv`, `pip`, `Cargo`, `PyTorch`, `NuGet`, `Gradle`, `Hugging Face`, `CapCut`, macOS `Xcode DerivedData` & `Homebrew`), old temp files, and project build folders (`node_modules`, `target`, `.venv`, `.next`). Nothing is pre-ticked, risky targets (`target/release/*.exe`, Ollama models) are warned, and confirmed items move strictly to the **Recycle Bin / Trash**.
- **🛠 Guided optimizations:** Detects large `WSL2` / `Docker .vhdx`, macOS `Docker.raw`, and `WinSxS` and provides safe, copyable commands without modifying them automatically.

---

## 5. ⌨ Controls & Shortcuts

| Control | Where | Action |
| :--- | :--- | :--- |
| **`F1`** | Anywhere | Toggle the in-app Field Guide / Wiki |
| **`Ctrl + K` / `⌘ + K`** | Storage (scanned drive) | Instant search across the active scan |
| **Single-click** | 3D City | Select building & pin bottom inspector bar |
| **Double-click** | 3D City | Enter folder district or subfolder |
| **Drag / Scroll** | 3D City | Pan / zoom around pointer |
| **`Backspace`** | Storage / 3D City | Go up one level (or back to This PC) |
| **Right-click** | Files & folders | Reveal in Explorer / Finder |
| **Right-click** | Mini Bar | Open native Dock & AppBar menu |
| **Double-click edge** | Mini Bar | Toggle `20 px` thin ↔ wide mode |
