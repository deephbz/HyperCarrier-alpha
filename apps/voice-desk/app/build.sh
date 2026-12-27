#!/bin/sh
# Builds and signs ~/Applications/Pi Voice.app. A stable signing identity keeps the microphone permission across builds.
set -eu
cd "$(dirname "$0")"
out="${1:-$HOME/Applications/Pi Voice.app}"
rm -rf build; mkdir -p "build/Pi Voice.app/Contents/MacOS" "build/Pi Voice.app/Contents/Resources"
xcrun swiftc -O -swift-version 5 -target arm64-apple-macos15.0 Sources/*.swift -o "build/Pi Voice.app/Contents/MacOS/PiVoice"
cp Info.plist "build/Pi Voice.app/Contents/"; cp Resources/* "build/Pi Voice.app/Contents/Resources/"
id=$(security find-identity -v -p codesigning | awk 'NR==1 && $2 ~ /^[0-9A-F]{40}$/ {print $2}')
codesign --force --sign "${id:--}" "build/Pi Voice.app"
mkdir -p "$(dirname "$out")"; rm -rf "$out"; cp -R "build/Pi Voice.app" "$out"
echo "$out"
