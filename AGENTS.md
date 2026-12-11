# Engineering Standards

XTRUCTURE is a source-available (PolyForm Shield 1.0.0) desktop app that shows what fills a disk, how it grows,
and what can safely be cleaned. Same conventions as the other Oracliom repos.

### 1. Working style
- **Act, don't ask** for routine technical choices (naming, libraries, structure): pick the
  simplest standard idiom and record assumptions in the commit message.
- **Inspect before asking:** answer questions from the code, tests and config first.
- **Ask first only** for destructive or irreversible actions (deleting files, dropping data,
  force-pushing, rewriting history) or truly contradictory requirements.
- **Change manifest:** before a change touching more than one file, show a table of
  target file, nature of change, and breaking impact; then go ahead.

### 2. Product invariants (never break these)
- **Read-only by default.** Scanning never changes the disk. Any cleanup feature must show a
  preview first, move to the Recycle Bin / Trash (never permanent delete by default) and act
  only on items the user picked.
- **Never auto-delete.** Suggestions are suggestions; the user confirms each one.
- **No telemetry.** Scan results stay on the machine; nothing is uploaded.
- **Do not follow links:** symlinks and junctions are skipped so nothing is counted twice.
- **Online-only cloud files** (OneDrive / Google Drive placeholders) are reported apart:
  they take no space on this disk.

### 3. Conventional commits
`<type>(<scope>): <imperative subject under 50 chars>`
- Types: `feat`, `fix`, `refactor`, `perf`, `chore`, `test`, `docs`, `build`, `ci`.
- Scopes: `ui`, `scan`, `tauri`, `docs`, `ci`, `deps`, `config`.
- Never mention AI, LLMs or prompt tools in commit messages; no AI co-author trailers.

### 4. Commit granularity
- Atomic commits: refactor, then feat/fix, then test. At most 5 staged files per commit
  (lockfiles and docs excluded). Every commit compiles and passes tests.

### 5. Definition of done
- `python scripts/verify.py` passes (frontend build, typecheck and tests; `cargo test`;
  secret scan when gitleaks is installed). Narrow with `--only frontend|rust|secrets`.
- Behaviour changes come with a test. Pure logic lives in plain modules
  (`src/treemap.ts`, `src/format.ts`, `src-tauri/src/insights.rs`) so it can be tested.

### 6. Repository map
| Path | What lives there |
| :--- | :--- |
| `src/` | React + Vite + TypeScript UI (treemap, folder list, top 10, breakdowns). |
| `src-tauri/src/scan.rs` | Parallel read-only disk scan into a folder tree. |
| `src-tauri/src/insights.rs` | Views built from a scan: folder contents, top 10 heavy folders, summary. |
| `src-tauri/src/main.rs` | Tauri commands and scan progress events. |
| `tests/` | Node test runner specs for the UI logic. |
| `docs/ARCHITECTURE.md` | Colored diagrams of parts and data flow. |
| `docs/RESEARCH.md` | State of the art and the phased plan. |

### 7. Commands
- Install: `npm install`
- Dev desktop: `npm run tauri dev`
- UI tests: `npm test`
- Build the app: `npm run build:app`
- Verify everything: `python scripts/verify.py`

### 8. Gotchas
- Windows file names are case-insensitive: never give a component and a module names that
  differ only by case (`Treemap.tsx` vs `treemap.ts`); hence `TreemapView.tsx`.
- Tauri command arguments are camelCase in the UI and snake_case in Rust.
- `tauri::generate_context!` needs `dist/` to exist: run `npm run build` once before `cargo test`.

### 9. Never
- Never read, print or commit `.env` files, keys or tokens.
- Never force-push or rewrite published history.
- Never commit build output, `node_modules/` or `src-tauri/target/`.
- Never delete user files without an explicit, per-item confirmation from the user.

### 10. Documentation
- Explain structure and flows with text plus a colored Mermaid diagram (palette in
  `docs/ARCHITECTURE.md`); write for an engineer new to the repo.
- Every pull request says what changed and why, how it was verified, and includes a colored
  Mermaid diagram of the changed flow. Changes that add or rewire a part update
  `docs/ARCHITECTURE.md` in the same pull request.
