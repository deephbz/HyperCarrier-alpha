#!/bin/bash
# Install the built app in the current user's Applications folder.
set -euo pipefail
umask 077
cd "$(dirname "$0")"

if [[ $# == 0 ]]; then
	replace=false
elif [[ $# == 1 && $1 == --replace ]]; then
	replace=true
else
	echo "Usage: ./install.sh [--replace]" >&2
	exit 2
fi

name='AmPi Roam.app'
apps="$HOME/Applications"
app="$apps/$name"
backup=""
stage="$apps/.AmPi Roam.install-$$.app"
if [[ -e "$app" || -L "$app" ]]; then
	[[ $replace == true && -d "$app" && ! -L "$app" ]] || {
		echo "An app already exists at $app. Use --replace to retain it as a rollback copy." >&2
		exit 1
	}
	installed_id=$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")
	[[ $installed_id == org.hypercarrier.ampi-roam ]] || {
		echo "The existing app has a different bundle identifier: $installed_id" >&2
		exit 1
	}
fi

mkdir -p "$apps"
if [[ -e "$stage" || -L "$stage" ]]; then
	echo "Staging path already exists: $stage" >&2
	exit 1
fi
cleanup() {
	if [[ -e "$stage" || -L "$stage" ]]; then rm -rf "$stage"; fi
	if [[ -n "$backup" && -e "$backup" && ! -e "$app" && ! -L "$app" ]]; then
		mv "$backup" "$app"
	fi
}
trap cleanup EXIT

./build.sh
ditto ".build/$name" "$stage"
codesign --verify --strict "$stage"
if [[ -e "$app" ]]; then
	backup="$apps/AmPi Roam.rollback.$(date -u +%Y%m%dT%H%M%SZ).app"
	[[ ! -e "$backup" && ! -L "$backup" ]] || {
		echo "Rollback path already exists: $backup" >&2
		exit 1
	}
	mv "$app" "$backup"
fi
if ! mv "$stage" "$app"; then
	exit 1
fi
echo "Installed $app"
if [[ -n "$backup" ]]; then echo "Previous app: $backup"; fi
