"""Tests for picking the per-platform installers and building version.json (no R2 calls)."""

import hashlib
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from publish_release_to_r2 import build_manifest, find_installers  # noqa: E402

TAURI_ASSETS = [
    "XTRUCTURE_0.2.0_x64-setup.exe",
    "XTRUCTURE_0.2.0_x64_en-US.msi",
    "XTRUCTURE_0.2.0_universal.dmg",
    "XTRUCTURE_universal.app.tar.gz",
    "XTRUCTURE_0.2.0_amd64.AppImage",
    "XTRUCTURE_0.2.0_amd64.deb",
    "XTRUCTURE-0.2.0-1.x86_64.rpm",
]


class TestPublish(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def make(self, names):
        for name in names:
            (self.dir / name).write_bytes(name.encode())

    def test_picks_one_main_installer_per_platform(self):
        self.make(TAURI_ASSETS)
        found = find_installers(self.dir)
        self.assertEqual({p: f.name for p, f in found.items()}, {
            "windows-x64": "XTRUCTURE_0.2.0_x64-setup.exe",
            "macos-universal": "XTRUCTURE_0.2.0_universal.dmg",
        })

    def test_missing_platform_fails(self):
        self.make([a for a in TAURI_ASSETS if not a.endswith(".dmg")])
        with self.assertRaises(SystemExit) as ctx:
            find_installers(self.dir)
        self.assertIn("macos-universal", str(ctx.exception))

    def test_windows_and_mac_are_enough(self):
        # What release.yml actually builds: no Linux bundles.
        self.make([a for a in TAURI_ASSETS if not a.endswith((".AppImage", ".deb", ".rpm"))])
        self.assertEqual(set(find_installers(self.dir)), {"windows-x64", "macos-universal"})

    def test_manifest_urls_and_checksums(self):
        self.make(TAURI_ASSETS)
        manifest = build_manifest("0.2.0", find_installers(self.dir), "https://cdn.example", "xtructure")
        self.assertEqual(manifest["version"], "0.2.0")
        win = manifest["platforms"]["windows-x64"]
        self.assertEqual(win["download_url"], "https://cdn.example/xtructure/v0.2.0/XTRUCTURE-v0.2.0-windows-x64-setup.exe")
        self.assertEqual(win["latest_url"], "https://cdn.example/xtructure/latest/XTRUCTURE-windows-x64-setup.exe")
        self.assertEqual(win["sha256"], hashlib.sha256(b"XTRUCTURE_0.2.0_x64-setup.exe").hexdigest())
        self.assertEqual(set(manifest["platforms"]), {"windows-x64", "macos-universal"})


if __name__ == "__main__":
    unittest.main()
