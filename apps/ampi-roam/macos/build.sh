#!/bin/bash
# Build a local AmPi Roam Dock app bundle. Does not install or launch it.
set -euo pipefail
umask 077
cd "$(dirname "$0")"

if [[ $# != 0 ]]; then
	echo "Usage: ./build.sh" >&2
	exit 2
fi

swift build --configuration release
bundle="$PWD/.build/AmPi Roam.app"
contents="$bundle/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
cp .build/release/AmPiRoamDock "$contents/MacOS/AmPiRoamDock"
iconset=.build/AmPiRoam.iconset
rm -rf "$iconset"
mkdir -p "$iconset"
for size in 16 32 128 256 512; do
	swift scripts/render-icon.swift Resources/AppIcon.svg "$iconset/icon_${size}x${size}.png" "$size"
	swift scripts/render-icon.swift Resources/AppIcon.svg "$iconset/icon_${size}x${size}@2x.png" "$((size * 2))"
done
iconutil -c icns "$iconset" -o "$contents/Resources/AppIcon.icns"
cat > "$contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
	<key>CFBundleName</key><string>AmPi Roam</string>
	<key>CFBundleDisplayName</key><string>AmPi Roam</string>
	<key>CFBundleIdentifier</key><string>org.hypercarrier.ampi-roam</string>
	<key>CFBundleExecutable</key><string>AmPiRoamDock</string>
	<key>CFBundleIconFile</key><string>AppIcon</string>
	<key>CFBundlePackageType</key><string>APPL</string>
	<key>CFBundleShortVersionString</key><string>0.1.0</string>
	<key>CFBundleVersion</key><string>1</string>
	<key>LSMinimumSystemVersion</key><string>13.0</string>
	<key>NSHighResolutionCapable</key><true/>
	<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
plutil -lint "$contents/Info.plist"
codesign --force --deep --sign - "$bundle"
codesign --verify --strict "$bundle"
printf 'Built %s\n' "$bundle"
