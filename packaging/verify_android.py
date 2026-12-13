"""Reject anything other than a newer, production-signed Uniway Remote APK."""
import argparse
import os
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = "org.remotecontrol.share"


def build_tools():
    if os.environ.get("ANDROID_BUILD_TOOLS"):
        return Path(os.environ["ANDROID_BUILD_TOOLS"])
    sdk = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
    if not sdk:
        raise ValueError("Set ANDROID_HOME or ANDROID_BUILD_TOOLS")
    paths = [p for p in (Path(sdk) / "build-tools").iterdir()
             if re.fullmatch(r"\d+\.\d+\.\d+", p.name)
             and (p / "apksigner").is_file() and (p / "aapt").is_file()]
    if not paths:
        raise ValueError("Android SDK Build Tools not installed")
    return max(paths, key=lambda p: tuple(map(int, p.name.split("."))))


def parse_apk(certs, badging, pin):
    # SDK 37 labels the signer by signing scheme (e.g. "V3.0 Signer:").
    # Count all certificate lines first so a second, unfamiliar signer fails closed.
    lines = [line for line in certs.splitlines() if "certificate SHA-256 digest:" in line]
    signer = re.fullmatch(r"(?:Signer #\d+|V\d+(?:\.\d+)? Signer:) certificate SHA-256 digest: ([0-9a-fA-F]{64})",
                          lines[0]) if len(lines) == 1 else None
    if not re.fullmatch("[0-9a-f]{64}", pin) or not signer or signer[1].lower() != pin:
        raise ValueError("APK signer does not match the pinned release certificate")
    if "application-debuggable" in badging or "application-testOnly" in badging:
        raise ValueError("Debug or test APK is not a release")
    match = re.search(r"^package: name='([^']+)' versionCode='(\d+)' versionName='(\d+\.\d+\.\d+)'", badging, re.M)
    if not match or match[1] != PACKAGE:
        raise ValueError("Unexpected Android package or missing version")
    return match[3], int(match[2])


def inspect(apk):
    tools = build_tools()
    certs = subprocess.check_output([tools / "apksigner", "verify", "--print-certs", apk], text=True)
    badging = subprocess.check_output([tools / "aapt", "dump", "badging", apk], text=True)
    return parse_apk(certs, badging, (ROOT / "android/release-cert.sha256").read_text().strip())


def validate(current, expected, tag, previous=None):
    version, code = current
    if current != expected or tag != "v" + version or code <= 0:
        raise ValueError("APK version, Gradle version and release tag must agree")
    if previous:
        old, old_code = previous
        if code <= old_code or tuple(map(int, version.split("."))) <= tuple(map(int, old.split("."))):
            raise ValueError("Both versionCode and versionName must increase")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--previous", type=Path)
    args = parser.parse_args()
    current = inspect(args.apk)
    gradle = (ROOT / "android/app/build.gradle").read_text()
    expected = (re.search(r"^\s*versionName '([\d.]+)'", gradle, re.M)[1],
                int(re.search(r"^\s*versionCode (\d+)", gradle, re.M)[1]))
    validate(current, expected, args.tag, inspect(args.previous) if args.previous else None)
    print(f"Verified release certificate and package {PACKAGE} {current[0]} ({current[1]})")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(f"Android release blocked: {error}")
