# State of the art and plan

What exists for understanding and reclaiming disk space, where the gap is, and how
XTRUCTURE fills it in five phases. Written December 2026.

## What exists

```mermaid
flowchart LR
    subgraph fast["Fast scanners"]
        wiz["WizTree<br/>reads the NTFS MFT<br/>proprietary"]:::external
        newmft["aSpaceScan, eDirStat (MIT),<br/>Canopy (GPL-3)<br/>MFT, young projects"]:::external
    end
    subgraph classic["Classic analyzers"]
        wds["WinDirStat 2.x (GPLv2)<br/>treemap, duplicates"]:::external
        tui["ncdu, gdu, dust<br/>terminal"]:::external
    end
    subgraph history["History over time"]
        comm["TreeSize, FolderSizes<br/>commercial"]:::external
        oss["Delta, seye, storage-analyzer<br/>small open-source"]:::external
    end
    subgraph clean["Cleaners"]
        bleach["BleachBit, Storage Sense,<br/>npkill / kondo for dev folders"]:::external
    end
    gap["Gap: one desktop app<br/>with scan + history + safe advisor"]:::gate
    fast --> gap
    classic --> gap
    history --> gap
    clean --> gap
    gap --> x["XTRUCTURE"]:::ours
    classDef external fill:#f3f4f6,stroke:#6b7280,color:#374151
    classDef gate fill:#fef9c3,stroke:#ca8a04,color:#713f12
    classDef ours fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
```

- **Speed comes from the MFT.** WizTree reads the NTFS Master File Table directly instead of
  walking folders, so a whole drive is mapped in seconds; it needs admin rights and is not
  open source. Newer open-source tools copy the idea (aSpaceScan, eDirStat, Canopy), but
  they are young and their speed claims are their own.
- **WinDirStat** (GPLv2, revived in 2024 with 2.x) is the classic open-source analyzer:
  directory tree, treemap, extension list, duplicates. It has no history.
- **History is the gap.** Tracking which folders grew is mostly a commercial feature
  (TreeSize's disk usage comparison, FolderSizes' trend analysis). Open-source options exist
  (Delta, seye, storage-analyzer on DUC) but are small or server-oriented.
- **Cleaners** either clean a fixed list blindly (BleachBit, Storage Sense) or handle one niche
  (npkill and kondo for `node_modules` / `target`). None explains *why* space is used or how
  risky each removal is.

## What a real machine looks like

A scan of a 458 GB developer laptop (2.9 million files, 4 minutes with a plain Python walk)
showed why a ranked, explained list matters more than a raw tree:

| Kind | Size | Typical action |
| :--- | ---: | :--- |
| Media library (music, samples, drone video) | ~95 GB | Move to external or cloud storage |
| Build output (`node_modules`, Rust `target`, `.venv`, `.next`) | ~66 GB | Delete for idle projects: rebuilds on demand |
| Windows (component store, hibernation file) | ~48 GB | `DISM /StartComponentCleanup`, `powercfg /h off` |
| App VMs and caches (desktop AI VM, Docker, Google Drive cache) | ~25 GB | Clean from the owning app |
| Package-manager caches (Yarn, npm, uv, nvm, VS Code VSIX) | ~13 GB | Their own clean commands |
| Local AI models (Ollama) | ~10 GB | `ollama rm` unused models |

Lessons for the design: (1) the biggest *folder* is never the answer: the *heavy* folders
are; (2) a lot of space is rebuildable and safe, but only if you know which project is idle;
(3) cloud placeholders and system files distort naive totals.

## Plan

```mermaid
flowchart LR
    p1["1 · Scan, treemap, top 10"]:::output --> p2["2 · History<br/>snapshots, growth"]:::ours
    p2 --> p3["3 · Cleanup advisor<br/>rules, risk, preview"]:::ours
    p3 --> p4["4 · MFT fast scan,<br/>schedules, RAM/CPU"]:::ours
    p4 --> p5["5 · macOS, releases"]:::ours
    classDef ours fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef output fill:#dcfce7,stroke:#16a34a,color:#14532d
```

1. **Scan, treemap, top 10** (done): parallel read-only scan, squarified treemap, heavy-folder
   top 10, biggest files, by type, by age, cloud-only bytes.
2. **History:** store a compact snapshot per scan in SQLite (folders down to a size threshold),
   compare any two, chart growth, "what grew this week", top 10 over time.
3. **Cleanup advisor:** a rule pack that recognises known reclaimable space (build folders of
   projects untouched for N days, package caches, temp, Windows component store, hibernation
   file, old installers in Downloads, Docker/WSL disks that can be compacted). Each suggestion
   shows size, risk (safe / rebuilds / your call), and the exact command or action. Preview
   first, Recycle Bin only, never automatic.
4. **Speed and memory:** MFT fast path when elevated on NTFS (with the normal walk as
   fallback), incremental rescans, scheduled scans, and a live view of RAM and CPU by program
   recorded beside the disk history.
5. **macOS and releases:** APFS specifics (purgeable space, snapshots), signed builds on
   GitHub releases.

## Sources

- WinDirStat: https://github.com/windirstat/windirstat
- WizTree (proprietary, MFT): https://alternativeto.net/software/wiztree/about
- aSpaceScan: https://sourceforge.net/projects/spacescanspacescan/
- eDirStat: https://docs.rs/crate/edirstat/2.0.0
- Canopy: https://awesome.ecosyste.ms/projects/github.com%2Fnathannncurtis%2Fcanopy
- TreeSize disk usage comparison: https://manuals.jam-software.com/treesize/EN/disk_usage_comparison.html
- FolderSizes history: https://www.foldersizes.com/features/diskspacehistory
- Delta: https://www.linuxlinks.com/delta-disk-space-analyzer-historical-tracking/
- seye: https://github.com/pericles-tpt/seye
- storage-analyzer: https://github.com/caco3/storage-analyzer
