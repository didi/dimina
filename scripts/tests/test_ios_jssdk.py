"""Check the SwiftPM resource graph separately from the Xcode sample's copy phase."""
import json
from pathlib import Path
import shutil
import subprocess
import unittest


ROOT = Path(__file__).resolve().parents[2]


class SwiftPackageResourcesTest(unittest.TestCase):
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
