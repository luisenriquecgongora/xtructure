// Structured offline Field Guide / Wiki for XTRUCTURE.
// Explains every visual metaphor, color, metric, and safety guarantee in plain English.

export type GuideTopicId = "engine" | "storage" | "minibar" | "cleanup" | "shortcuts";

export interface GuideLegend {
  label: string;
  color: string;
  meaning: string;
}

export interface GuideEntry {
  title: string;
  summary: string;
  bullets?: string[];
  legends?: GuideLegend[];
  tip?: string;
}

export interface GuideSection {
  id: GuideTopicId;
  icon: string;
  title: string;
  tagline: string;
  action?: { label: string; target: "storage" | "memory" | "cleanup" };
  entries: GuideEntry[];
}

export interface ShortcutRow {
  keys: string;
  where: string;
  action: string;
}

export const GUIDE_SECTIONS: GuideSection[] = [
  {
    id: "engine",
    icon: "⚙",
    title: "10-Piston Steam Engine (Memory & GPU)",
    tagline: "What RAM, GPU VRAM, Memory Limit, pistons, flywheel speed, steam puffs, and redline represent.",
    action: { label: "Open Memory & GPU", target: "memory" },
    entries: [
      {
        title: "Why 10 pistons per engine?",
        summary: "Each engine represents one memory pool divided into 10 cylinders (10% resolution each). At 70% used, 7 of 10 pistons actively pump up and down while the remaining 3 rest parked at idle.",
        bullets: [
          "RAM: Physical system memory used by running programs. Above 85–90%, the OS starts swapping data to the disk page file, which makes apps feel sluggish.",
          "GPU VRAM: Dedicated graphics card memory used by local AI models (Ollama), 3D apps, games, browsers, and desktop rendering — not GPU compute speed.",
          "Memory Limit (Commit): Total memory promised across physical RAM + disk page file. When this hits 100%, applications fail to allocate memory or crash.",
        ],
      },
      {
        title: "Flywheel RPM, steam puffs & thermal glow",
        summary: "The engine animates live pressure so you can feel system load at a glance without reading numbers.",
        legends: [
          { label: "Cool Cyan (0–69%)", color: "#22D3EE", meaning: "Healthy headroom — calm flywheel RPM and light steam puffs." },
          { label: "Warm Amber (70–89%)", color: "#F59E0B", meaning: "Heavy load — faster crankshaft, denser warm exhaust steam." },
          { label: "Redline (90–100%, Cyl 9–10)", color: "#EF4444", meaning: "Alert threshold — high RPM, hot exhaust, OS notification triggered." },
        ],
        tip: "GPU compute load (%) and temperature (°C) also boost the VRAM engine's flywheel RPM and steam rate — so an active AI generation or 3D render visibly revs the engine.",
      },
      {
        title: "Steam overflow (Ollama VRAM → RAM spill)",
        summary: "When a local Ollama model is larger than your free GPU VRAM, Ollama splits layers into system RAM and runs them on the CPU, which is much slower.",
        bullets: [
          "An amber Steam overflow banner appears above the engine room naming the spilling model.",
          "Click Unload in Local models (or inside the ✨ Recommendations rail) to free VRAM and RAM immediately.",
          "Prefer classic bars or boiling tanks? Switch anytime with ⚙ Steam Engine | 📊 Gauges | 🧪 Tanks in the Memory header.",
        ],
      },
    ],
  },
  {
    id: "storage",
    icon: "🏙",
    title: "3D City & 2D Map (Storage)",
    tagline: "How folders turn into districts and buildings, what cranes and weathering mean, and how instant browse + live scanning work.",
    action: { label: "Open Storage", target: "storage" },
    entries: [
      {
        title: "Reading the 3D City",
        summary: "XTRUCTURE turns every scanned folder into a game-style isometric city so the heaviest data jumps out immediately.",
        legends: [
          { label: "Building width & footprint", color: "#38BDF8", meaning: "Proportional to the folder or file's size on disk." },
          { label: "Building height & floors", color: "#818CF8", meaning: "Grows with √size (one floor every 9 units) so huge folders tower above small ones." },
          { label: "Cranes & scaffolding", color: "#FACC15", meaning: "Under construction — modified in the last 7 days (active growth)." },
          { label: "Weathered / faded towers", color: "#64748B", meaning: "Untouched for over 1 year — prime candidates for archiving or cleanup." },
        ],
        bullets: [
          "Districts are child folders separated by streets; buildings inside each district are its subfolders and big files.",
          "Single-click any building to select it and pin the bottom inspector bar (Open folder / Explorer / Finder); double-click to step inside.",
          "Small items beyond the top 24 in a district fold into one 'Everything else' block so the city stays clean.",
        ],
      },
      {
        title: "2D Map (Treemap) & file-type colors",
        summary: "Switch between 🏙 3D City and ▦ 2D Map in the Storage canvas header to see flat rectangles whose exact area matches disk usage.",
        legends: [
          { label: "Folders", color: "#38BDF8", meaning: "Nested directories — click to open." },
          { label: "Video & Audio", color: "#F472B6", meaning: "Movies, recordings, screen captures, and music." },
          { label: "Archives & Disk images", color: "#F59E0B", meaning: "ZIP/7z/ISO/VHDX installers and VM images." },
          { label: "Code & Programs", color: "#A78BFA", meaning: "Source code, build output, and executables." },
        ],
      },
      {
        title: "This PC overview, instant browse & live progressive scanning",
        summary: "Storage opens straight to This PC (All Drives) with zero waiting.",
        bullets: [
          "⚡ Cached drives open in milliseconds from your saved local snapshot.",
          "📁 Uncached drives open instantly in on-demand folder browse mode so you can inspect top folders immediately before deciding to run a deep scan.",
          "Live progressive 3D City: while a deep scan runs, the city streams and grows live every 1.5 seconds without resetting your pan or zoom camera.",
          "Use ← This PC anytime to return to the whole-computer overview, or press Ctrl+K to search every file and folder in the active scan.",
        ],
      },
    ],
  },
  {
    id: "minibar",
    icon: "📏",
    title: "Ultra-Thin Mini Bar & Docking",
    tagline: "Always-on-top 20 px telemetry strip with native edge docking, breakdown tooltips, and zero-overlap AppBar mode.",
    entries: [
      {
        title: "Meters & 'why' breakdown tooltips",
        summary: "At 20 px wide, the mini bar shows compact percentage bars plus tiny GB/MB figures underneath for RAM, GPU VRAM, and MAX (memory limit), followed by free space per drive.",
        bullets: [
          "Hover any meter to see a detailed 'why' tooltip listing the biggest apps, GPU temperature/compute load, and loaded Ollama models.",
          "Click any memory meter to jump straight into the full Memory & GPU Steam Engine room.",
          "Drag the side edge to widen the bar (app/folder names appear automatically), or double-click the edge to snap between 20 px thin and wide.",
        ],
      },
      {
        title: "Right-click Dock Menu & Reserve Screen Space",
        summary: "Right-click anywhere on the mini bar to open the native OS placement menu.",
        bullets: [
          "Dock Left / Right / Top / Bottom: automatically switches between vertical strip and horizontal bar layout.",
          "Full Height / Full Width: stretches cleanly along the docked screen edge.",
          "Reserve Screen Space (No Overlap) (Windows): registers a Windows AppBar so maximized windows stop at the bar's edge instead of covering it (automatically released when you expand or close).",
        ],
      },
    ],
  },
  {
    id: "cleanup",
    icon: "🧹",
    title: "Recommendations, What Changed & Safe Cleanup",
    tagline: "Strictly read-only by default, zero telemetry, Recycle Bin protection, and guided optimizations.",
    action: { label: "Open Clean up", target: "cleanup" },
    entries: [
      {
        title: "Read-only safety & zero telemetry",
        summary: "Scanning never modifies your disk, never uploads anything off your machine, and skips symlinks/junctions so nothing is double-counted.",
        bullets: [
          "Online-only cloud files (OneDrive / Google Drive placeholders) are reported separately because they occupy 0 bytes locally.",
          "Top 10 space users skips broad wrapper folders (like C:\\Users) when a single child holds over 60% of the size, pointing you straight to where the space actually sits.",
          "📈 What Changed compares your newest scan against the prior snapshot of that drive so you can see exactly which folders grew or shrank.",
        ],
      },
      {
        title: "Clean up vs. Guided optimizations",
        summary: "The Cleanup advisor separates one-click Recycle Bin items from system-level optimizations that need your own terminal command.",
        bullets: [
          "Nothing is ever pre-ticked. Confirmed items move to the Windows Recycle Bin / macOS Trash — never permanently deleted.",
          "Detects package caches (npm, Yarn, pnpm, uv, pip, Cargo, PyTorch, NuGet, Gradle, Hugging Face, CapCut, macOS Xcode DerivedData & Homebrew), old temp files, and project build output (node_modules, target, .venv, .next).",
          "Items carrying risk — such as Rust target/release/*.exe or Ollama models — display an explicit warning badge.",
          "🛠 Guided optimizations detects large WSL2/Docker .vhdx files, macOS Docker.raw, and WinSxS and gives you safe, copyable commands without touching them automatically.",
        ],
      },
    ],
  },
  {
    id: "shortcuts",
    icon: "⌨",
    title: "Controls, Shortcuts & Quick FAQ",
    tagline: "Keyboard shortcuts, mouse gestures, and answers to the most common questions.",
    entries: [
      {
        title: "Why is GPU VRAM high when I'm not gaming?",
        summary: "Windows desktop compositing (DWM), hardware-accelerated browsers (Chrome/Edge tabs), Electron apps, and local AI models (Ollama) all reserve GPU VRAM. Hover the GPU bar or open Biggest programs in Memory & GPU to see which app holds it.",
      },
      {
        title: "Why didn't clicking a drive immediately scan all 2 million files?",
        summary: "Full disk scans take time. Uncached drives open instantly in on-demand folder browse mode so you can explore right away, and start a full progressive 3D City scan only when you click Scan — then cache the result for instant reopening next time.",
      },
      {
        title: "Does XTRUCTURE send any data over the internet?",
        summary: "No. Scans, cached snapshots, and 7-day memory history stay strictly in your local app data folder. The only network call is localhost (127.0.0.1:11434) when checking local Ollama models.",
      },
    ],
  },
];

export const SHORTCUTS: ShortcutRow[] = [
  { keys: "F1", where: "Anywhere", action: "Toggle this Field Guide / Wiki" },
  { keys: "Ctrl + K / ⌘ + K", where: "Storage (scanned drive)", action: "Focus instant in-memory file & folder search" },
  { keys: "Single-click", where: "3D City", action: "Select building and pin bottom inspector bar" },
  { keys: "Double-click", where: "3D City", action: "Enter folder district or open subfolder" },
  { keys: "Drag / Scroll", where: "3D City", action: "Pan the city / zoom around cursor" },
  { keys: "Backspace", where: "3D City / Storage", action: "Go up one folder level (or back to This PC)" },
  { keys: "Right-click", where: "Files & folders", action: "Reveal item in Windows Explorer / macOS Finder" },
  { keys: "Right-click", where: "Mini Bar", action: "Open Dock menu (Left/Right/Top/Bottom, Full Span, AppBar)" },
  { keys: "Double-click edge", where: "Mini Bar", action: "Snap between 20 px ultra-thin and wide mode" },
];

export function filterGuideSections(query: string, topic: GuideTopicId | "all" = "all"): GuideSection[] {
  const q = query.trim().toLowerCase();
  const base = topic === "all" ? GUIDE_SECTIONS : GUIDE_SECTIONS.filter(s => s.id === topic);
  if (!q) return base;

  const out: GuideSection[] = [];
  for (const sec of base) {
    const secHit = sec.title.toLowerCase().includes(q) || sec.tagline.toLowerCase().includes(q);
    if (secHit) {
      out.push(sec);
      continue;
    }
    const entries = sec.entries.filter(e => {
      if (e.title.toLowerCase().includes(q) || e.summary.toLowerCase().includes(q)) return true;
      if (e.tip && e.tip.toLowerCase().includes(q)) return true;
      if (e.bullets?.some(b => b.toLowerCase().includes(q))) return true;
      if (e.legends?.some(l => l.label.toLowerCase().includes(q) || l.meaning.toLowerCase().includes(q))) return true;
      return false;
    });
    if (entries.length > 0) out.push({ ...sec, entries });
  }
  return out;
}
