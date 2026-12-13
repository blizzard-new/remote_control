#!/usr/bin/env bash
set -euo pipefail
adb install previous/RemoteControl-Android.apk
adb install -r packaging/release/RemoteControl-Android.apk
info=$(adb shell dumpsys package org.remotecontrol.share | tr -d '\r')
grep -Fx "versionName=${1#v}" <<< "$(sed 's/^[[:space:]]*//' <<< "$info")"
