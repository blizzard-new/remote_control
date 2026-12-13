import importlib.util
from pathlib import Path
import unittest

path = Path(__file__).resolve().parents[1] / "packaging/verify_android.py"
spec = importlib.util.spec_from_file_location("verify_android", path)
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class AndroidReleaseTests(unittest.TestCase):
    def test_signer_package_and_debug_flags(self):
        pin = "a" * 64
        signer = "Signer #1 certificate SHA-256 digest: " + pin
        apk = "package: name='org.remotecontrol.share' versionCode='26' versionName='0.5.21'"
        self.assertEqual(release.parse_apk(signer, apk, pin), ("0.5.21", 26))
        sdk37 = signer.replace("Signer #1", "V3.0 Signer:")
        self.assertEqual(release.parse_apk(sdk37, apk, pin), ("0.5.21", 26))
        for certs, manifest in [
            (sdk37.replace(pin, "b" * 64), apk), (signer + "\n" + sdk37, apk),
            (sdk37 + "\nUnknown certificate SHA-256 digest: " + pin, apk),
            ("", apk), (signer.replace(pin, "b" * 64), apk), (signer + "\n" + signer, apk),
            (signer, apk + "\napplication-debuggable"), (signer, apk.replace("share", "other")),
        ]:
            with self.assertRaises(ValueError):
                release.parse_apk(certs, manifest, pin)

    def test_tag_and_upgrade_path(self):
        current = ("0.5.21", 26)
        release.validate(current, current, "v0.5.21", ("0.5.20", 25))
        for previous in [("0.5.21", 25), ("0.5.20", 26), ("0.5.22", 27)]:
            with self.assertRaises(ValueError):
                release.validate(current, current, "v0.5.21", previous)
        with self.assertRaises(ValueError):
            release.validate(current, current, "v0.5.22")
        with self.assertRaises(ValueError):
            release.validate(current, ("0.5.21", 27), "v0.5.21")
