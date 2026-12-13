#!/usr/bin/env bash
# Only called after the projection test on a disposable CI emulator.
set -euo pipefail
cd "$(dirname "$0")/.."
phase() {
    adb shell am instrument -w -e class org.remotecontrol.share.UpdateRetentionTest \
        -e upgrade "$1" org.remotecontrol.share.test/androidx.test.runner.AndroidJUnitRunner \
        | tee /dev/stderr | grep -E '^OK \(1 test\)'
}
phase before
adb install -r -t app/build/outputs/apk/debug/app-debug.apk
phase after
