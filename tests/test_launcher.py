import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import launcher


class LauncherTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        for file in ("package.json", "package-lock.json", "tsconfig.json"):
            (self.root / file).write_text("{}", encoding="utf-8")
        (self.root / "index.html").write_text("new_001", encoding="utf-8")
        folder = self.root / "node_modules"
        (folder / ".bin").mkdir(parents=True)
        for name in ("vite", "tsc"):
            suffix = ".cmd" if os.name == "nt" else ""
            (folder / ".bin" / (name + suffix)).touch()
        (folder / launcher.DEP_STAMP).write_text(
            launcher.file_hash(self.root / "package-lock.json").hex(), encoding="ascii")
        (self.root / "data").mkdir()
        (self.root / "data" / "keep").write_text("private records", encoding="utf-8")

    def old_build(self):
        dist = self.root / "dist"
        (dist / "assets").mkdir(parents=True)
        (dist / "index.html").write_text("legacy without menu", encoding="utf-8")
        (dist / "assets" / "app.js").write_text("legacy", encoding="utf-8")
        return dist

    def fake_npm(self, root, args, offline=False):
        self.assertEqual(root, self.root)
        self.assertEqual(args[:4], ["run", "build", "--", "--outDir"])
        self.assertTrue(offline)
        dest = root / args[4]
        (dest / "assets").mkdir(parents=True)
        (dest / "index.html").write_bytes((root / "index.html").read_bytes())
        (dest / "assets" / "app.js").write_text("compiled", encoding="utf-8")

    def test_legacy_rebuild_then_offline_reuse_even_without_npm(self):
        dist = self.old_build()
        with patch.object(launcher, "npm", side_effect=self.fake_npm) as npm:
            launcher.prepare(self.root, lambda: False)
            npm.assert_called_once()
            self.assertEqual((dist / "index.html").read_text(), "new_001")
        with patch.object(launcher, "npm", side_effect=AssertionError("Must not run npm")):
            launcher.prepare(self.root, lambda: False)
        self.assertEqual((self.root / "data" / "keep").read_text(), "private records")

    def test_source_content_and_missing_asset_invalidate_build(self):
        source_file = self.root / "index.html"
        with patch.object(launcher, "npm", side_effect=self.fake_npm) as npm:
            launcher.prepare(self.root, lambda: False)
            dates = source_file.stat()
            source_file.write_text("new_002", encoding="utf-8")
            os.utime(source_file, ns=(dates.st_atime_ns, dates.st_mtime_ns))
            launcher.prepare(self.root, lambda: False)
            (self.root / "dist" / "assets" / "app.js").unlink()
            launcher.prepare(self.root, lambda: False)
            self.assertEqual(npm.call_count, 3)
            self.assertEqual((self.root / "dist" / "index.html").read_text(), "new_002")

    def test_does_not_replace_old_dist_if_server_active_or_build_fails(self):
        dist = self.old_build()
        with patch.object(launcher, "npm") as npm:
            with self.assertRaisesRegex(launcher.BuildError, "Close the running"):
                launcher.prepare(self.root, lambda: True)
            npm.assert_not_called()
        with patch.object(launcher, "npm", side_effect=subprocess.CalledProcessError(1, ["npm", "run"])):
            with self.assertRaises(subprocess.CalledProcessError):
                launcher.prepare(self.root, lambda: False)
        self.assertEqual((dist / "index.html").read_text(), "legacy without menu")
        self.assertFalse((dist / launcher.STAMP).exists())

    def test_changed_lock_reinstalls_before_build(self):
        package_lock = self.root / "package-lock.json"
        package_lock.write_text(json.dumps({"changed": True}), encoding="utf-8")
        with patch.object(launcher, "npm", side_effect=lambda root, args, offline=False:
                          self.fake_npm(root, args, offline) if args[0] == "run" else None) as npm:
            launcher.prepare(self.root, lambda: False)
        self.assertEqual(npm.call_args_list[0].args[1], ["ci", "--no-audit", "--no-fund"])
        self.assertTrue(npm.call_args_list[1].kwargs["offline"])
