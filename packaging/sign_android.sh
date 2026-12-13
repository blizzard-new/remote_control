#!/usr/bin/env bash
# Sign an unsigned Gradle release outside CI. Only the public APK is staged.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${ANDROID_RELEASE_KEYSTORE:?Set absolute path to the production keystore}"
: "${ANDROID_PASSWORD_FILE:?Set absolute path to the private password file}"
if [[ $# -ne 3 ]]; then
    echo 'Usage: bash packaging/sign_android.sh TAG PREVIOUS_APK OUTPUT_DIRECTORY' >&2
    exit 2
fi
tools=$(python3 -c 'import sys; sys.path.insert(0, "packaging"); import verify_android; print(verify_android.build_tools())')
mkdir -p "$3"
temp=$(mktemp -d "$3/sign.XXXXXXXX")
trap 'rm -rf "$temp"' EXIT
"$tools/apksigner" sign --v4-signing-enabled false --ks "$ANDROID_RELEASE_KEYSTORE" \
    --ks-pass "file:$ANDROID_PASSWORD_FILE" --out "$temp/signed.apk" \
    android/app/build/outputs/apk/release/app-release-unsigned.apk
python3 packaging/verify_android.py "$temp/signed.apk" --tag "$1" --previous "$2"
mv "$temp/signed.apk" "$3/RemoteControl-Android.apk"
