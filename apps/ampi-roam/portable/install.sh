#!/usr/bin/env bash
# Purpose: prepare pinned Pi Roam source, verify/install portable plugins, and expose the local CLI.
# Scope: per-user runtime setup on macOS and Linux; no server is started.
set -euo pipefail
umask 077

PORTABLE_DIR="$(cd -P "$(dirname "$0")" >/dev/null 2>&1 && pwd)"
# shellcheck source=upstream.lock
source "$PORTABLE_DIR/upstream.lock"

say() { printf '%s\n' "$*" >&2; }
fail() { say "ampi-pi-roam install: $*"; exit 1; }

for command_name in node npm curl tar; do
	command -v "$command_name" >/dev/null 2>&1 || fail "required command not found: $command_name"
done

if command -v shasum >/dev/null 2>&1; then
	sha_command=shasum
elif command -v sha256sum >/dev/null 2>&1; then
	sha_command=sha256sum
else
	fail "install shasum or sha256sum to verify the upstream archive"
fi

if ! node -e 'const [major = 0, minor = 0, patch = 0] = process.versions.node.split(".").map(Number); process.exit(major > 26 || (major === 26 && (minor > 3 || (minor === 3 && patch >= 1))) ? 0 : 1)'; then
	fail "Node.js 26.3.1 or newer is required; found $(node --version)"
fi

BIN_DIR="${AMPI_BIN_DIR:-$HOME/.local/bin}"
mkdir -p "$BIN_DIR"
LAUNCHER="$BIN_DIR/ampi-pi-roam"
if [[ -L "$LAUNCHER" ]]; then
	[[ "$(readlink "$LAUNCHER")" == "$PORTABLE_DIR/ampi-pi-roam" ]] || fail "$LAUNCHER points elsewhere and was left untouched"
elif [[ -e "$LAUNCHER" ]]; then
	fail "$LAUNCHER already exists and was left untouched"
fi

APP_HOME="${AMPI_ROAM_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/ampi-roam}"
mkdir -p "$APP_HOME/upstream" "$APP_HOME/plugin-backups"
chmod 700 "$APP_HOME" "$APP_HOME/upstream" "$APP_HOME/plugin-backups"

NODE_BIN="$(node -p 'process.execPath')"
printf '%s\n' "$NODE_BIN" > "$APP_HOME/node-path"
chmod 600 "$APP_HOME/node-path"

SOURCE_DIR="$APP_HOME/upstream/$UPSTREAM_COMMIT"
PIN_FILE="$SOURCE_DIR/.ampi-roam-pin"
EXPECTED_PIN="$UPSTREAM_COMMIT $UPSTREAM_SHA256"
if [[ -f "$PIN_FILE" ]] && [[ "$(cat "$PIN_FILE")" == "$EXPECTED_PIN" ]] && [[ -f "$SOURCE_DIR/apps/p4/src/bin.ts" ]]; then
	say "Using verified Pi Roam source $UPSTREAM_COMMIT"
else
	TEMP_DIR="$(mktemp -d "$APP_HOME/.prepare.XXXXXXXX")"
	trap 'rm -rf "$TEMP_DIR"' EXIT
	ARCHIVE="$TEMP_DIR/pi-roam.tar.gz"
	STAGED_SOURCE="$TEMP_DIR/source"
	mkdir -p "$STAGED_SOURCE"
	say "Downloading pinned Pi Roam source"
	curl -fsSL --retry 3 "https://codeload.github.com/earendil-works/pi/tar.gz/$UPSTREAM_COMMIT" -o "$ARCHIVE"
	ACTUAL_SHA256="$("$sha_command" -a 256 "$ARCHIVE" | awk '{print $1}')"
	[[ "$ACTUAL_SHA256" == "$UPSTREAM_SHA256" ]] || fail "upstream archive digest mismatch"
	tar -xzf "$ARCHIVE" --strip-components=1 -C "$STAGED_SOURCE"
	[[ -f "$STAGED_SOURCE/apps/p4/src/bin.ts" && -f "$STAGED_SOURCE/package-lock.json" ]] || fail "pinned archive is missing Pi Roam source files"
	printf '%s\n' "$EXPECTED_PIN" > "$STAGED_SOURCE/.ampi-roam-pin"
	chmod -R go-rwx "$STAGED_SOURCE"
	if [[ -e "$SOURCE_DIR" ]]; then
		mv "$SOURCE_DIR" "$APP_HOME/upstream/$UPSTREAM_COMMIT.previous.$(date +%Y%m%d%H%M%S)"
	fi
	mv "$STAGED_SOURCE" "$SOURCE_DIR"
	rm -rf "$TEMP_DIR"
	trap - EXIT
fi

if [[ ! -f "$SOURCE_DIR/.ampi-roam-ready" ]] || [[ ! -f "$SOURCE_DIR/packages/ai/dist/providers/compat-schema.js" ]] || [[ ! -d "$SOURCE_DIR/node_modules" ]]; then
	INSTALL_LOG="$APP_HOME/install.log"
	say "Installing pinned npm dependencies (lifecycle scripts disabled)"
	# The source CLI imports the compiled provider schema. Build only its
	# prerequisites, using the model catalog shipped at this revision.
	if ! (cd "$SOURCE_DIR" &&
		npm ci --no-audit --no-fund --ignore-scripts --userconfig=/dev/null &&
		npm run build --workspace=packages/telemetry &&
		npm run build --workspace=packages/schema &&
		npm run hydrate:model-data &&
		npm run build:offline --workspace=packages/ai
	) >"$INSTALL_LOG" 2>&1; then
		fail "dependency installation or provider build failed; inspect the local log at $INSTALL_LOG"
	fi
	printf '%s\n' "$EXPECTED_PIN" > "$SOURCE_DIR/.ampi-roam-ready"
	chmod 600 "$SOURCE_DIR/.ampi-roam-ready" "$INSTALL_LOG"
fi

"$NODE_BIN" "$PORTABLE_DIR/bundle.mjs" verify >&2
PLUGIN_CHECK="$APP_HOME/plugin-check.json"
check_plugin() {
	local plugin_dir="$1"
	local label="$2"
	say "Checking $label against the pinned Pi Roam source"
	if ! "$NODE_BIN" --conditions=source --disable-warning=ExperimentalWarning "$SOURCE_DIR/apps/p4/src/bin.ts" plugin check "$plugin_dir" --json >"$PLUGIN_CHECK"; then
		fail "$label did not pass Pi Roam plugin check; inspect $PLUGIN_CHECK"
	fi
	"$NODE_BIN" -e 'const fs=require("node:fs"); const findings=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); const errors=findings.filter((item)=>item.level==="error"); if(errors.length){ for(const error of errors) console.error(`${error.path}: ${error.text}`); process.exit(1); }' "$PLUGIN_CHECK" || fail "$label has plugin check errors"
}

CHECK_DIR="$(mktemp -d "$APP_HOME/.plugin-check.XXXXXXXX")"
trap 'rm -rf "$CHECK_DIR"' EXIT
"$NODE_BIN" "$PORTABLE_DIR/bundle.mjs" stage "$CHECK_DIR/plugins" >&2
check_plugin "$CHECK_DIR/plugins/hc-ampi" "hc.ampi"
check_plugin "$CHECK_DIR/plugins/hc-compact-threshold" "hc.compact-threshold"

PI_NAME="${AMPI_LOCAL_PI_NAME:-ampi-local}"
PI_PATHS="$("$NODE_BIN" --conditions=source --disable-warning=ExperimentalWarning "$SOURCE_DIR/apps/p4/src/bin.ts" --pi "$PI_NAME" paths --json)"
PI_CONFIG="$(printf '%s' "$PI_PATHS" | "$NODE_BIN" -e 'let input=""; process.stdin.setEncoding("utf8"); process.stdin.on("data", chunk => input += chunk); process.stdin.on("end", () => { const paths=JSON.parse(input); if(typeof paths.config !== "string") process.exit(1); process.stdout.write(paths.config); });')"
[[ -n "$PI_CONFIG" ]] || fail "could not read Pi Roam's config path"

"$NODE_BIN" "$PORTABLE_DIR/bundle.mjs" install "$PI_CONFIG/plugins" "$APP_HOME/plugin-backups" >&2
check_plugin "$PI_CONFIG/plugins/hc-ampi" "installed hc.ampi"
check_plugin "$PI_CONFIG/plugins/hc-compact-threshold" "installed hc.compact-threshold"

if [[ ! -L "$LAUNCHER" ]]; then
	ln -s "$PORTABLE_DIR/ampi-pi-roam" "$LAUNCHER"
fi

say "Installed $LAUNCHER for Pi $PI_NAME"
say "The local server was not started. The dock app can use $LAUNCHER as piRoamCLI."
rm -rf "$CHECK_DIR"
trap - EXIT
