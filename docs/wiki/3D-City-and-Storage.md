# 🏙 3D City & 2D Map (Storage)

Storage opens straight to **This PC (All Drives)** so you can see your whole computer immediately.

## Reading the 3D City
| Visual Cue | Meaning |
| :--- | :--- |
| **District** | A child folder separated by streets. |
| **Building width / footprint** | Proportional to the folder or file's size on disk. |
| **Building height & floors** | Scales with `√size` (one floor per 9 units) so heavy folders tower clearly. |
| **Cranes & scaffolding** | Modified in the **last 7 days** ("under construction" — active growth). |
| **Weathered / faded towers** | Untouched for **over 1 year** — strong candidates for cleanup or archiving. |
| **"Everything else"** | Smaller items beyond the top 24 per district rolled up into one clean block. |

## 2D Map (Treemap)
Toggle **🏙 3D City | ▦ 2D Map** in the Storage header to view flat rectangles sized strictly by disk area, color-coded by file family (blue = folders, pink = video/audio, amber = archives/disk images, purple = code/programs, teal = images/docs).

## Instant Browse, Caching & Live Progressive Scanning
- **⚡ Cached drives** reopen in milliseconds from `<app_data>/scans/*.json`.
- **📁 Uncached drives** open immediately in **on-demand browse mode** (single level) without forcing a full scan.
- Starting a full scan streams **live progressive 3D City snapshots every 1.5 seconds** without resetting your pan or zoom camera.
- Press **`Ctrl + K` / `⌘ + K`** to search every file and folder in the current scan instantly, or click **← This PC** to return to all drives.
