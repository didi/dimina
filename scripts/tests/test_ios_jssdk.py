"""Check the SwiftPM resource graph separately from the Xcode sample's copy phase."""
import json
from pathlib import Path
import shutil
import subprocess
import unittest
import zipfile


ROOT = Path(__file__).resolve().parents[2]


class SwiftPackageResourcesTest(unittest.TestCase):
    def test_runtime_file_sizes_cover_the_entire_archive(self):
        runtime = ROOT / "shared/jssdk"
        config = json.loads((runtime / "config.json").read_text())
        with zipfile.ZipFile(runtime / "main.zip") as archive:
            files = {entry.filename: entry.file_size for entry in archive.infolist() if not entry.is_dir()}
        for entry in ("main/pageFrame.html", "main/assets/pageFrame.js", "main/assets/service.js"):
            self.assertGreater(files.get(entry, 0), 0, entry)
        self.assertEqual(config.get("files"), files)

    @unittest.skipUnless(shutil.which("swift"), "Requires SwiftPM")
    def test_runtime_comes_from_shared_and_apps_remain_host_supplied(self):
        manifest = json.loads(subprocess.check_output(
            ["swift", "package", "dump-package"], cwd=ROOT, timeout=60,
        ))
        core = next(target for target in manifest["targets"] if target["name"] == "Dimina")
        directory = ROOT / core["path"]
        copied = {
            (directory / resource["path"]).resolve()
            for resource in core["resources"] if "copy" in resource["rule"]
        }
        self.assertIn(ROOT / "shared/jssdk", copied)
        self.assertNotIn(directory / "Resources/JsSdk.bundle", copied)
        self.assertIn(directory / "Resources/JsApp.bundle", copied)
        self.assertNotIn(ROOT / "shared/jsapp", copied)
