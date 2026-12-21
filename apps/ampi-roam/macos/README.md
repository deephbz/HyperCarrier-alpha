---
purpose: Build the small macOS Dock window for AmPi on Pi Roam.
scope: A local Pi Roam client with an optional HTTPS primary and an optional private sign-in helper.
out-of-scope: AmPi plugin, Pi Roam installation, host network setup and credential storage.
---

# AmPi Roam for macOS

This is a small WebKit window for the AmPi app in Pi Roam. It can run on one
Mac without a network or primary server. With a configured HTTPS primary, it
connects there when available and starts a local Pi as a fallback. Each Pi
keeps its own sessions and browser sign-in.

## Build

Install Apple's Xcode Command Line Tools, then run:

```sh
cd apps/ampi-roam/macos
./build.sh
open ".build/AmPi Roam.app"
```

The build creates and signs an app bundle inside this directory. It does not
install or start the app. Move the bundle to Applications if you want it in the
Dock. Pi Roam and its CLI must be installed separately.

For an explicit user-level installation, run `./install.sh`. It installs into
`~/Applications` and refuses to replace an existing app unless you pass
`--replace`. Replacement keeps the previous bundle beside the new app as a
timestamped rollback copy. This installer does not start the app or add a
login item.

## Local-only use

With no primary configured, the app starts the default local Pi on loopback.
It reads the one-use owner link from `pi-roam start` directly into the app.
The link is never printed to a terminal or put in process arguments.

The app looks for `ampi-pi-roam` and `pi-roam` in `~/.local/bin`, then checks
common Homebrew paths and the GUI process path. If the CLI lives elsewhere,
set its absolute path:

```sh
defaults write org.hypercarrier.ampi-roam piRoamCLI -string /absolute/path/to/pi-roam
```

To use a named local Pi instead of the CLI's default:

```sh
defaults write org.hypercarrier.ampi-roam localPiName -string ampi-local
```

Omit or clear `localPiName` to use the CLI's default Pi. **Server → Use Local Pi**
starts or reconnects to that local Pi. **Server → Sign In…** asks the CLI for a
fresh owner link. This may invalidate an unused owner link for the same Pi.

## Optional primary and failover

Choose **Server → Configure Primary…** and enter only the HTTPS origin, such
as `https://pi.example.net/`. The app checks its root for the Pi Roam page at
launch and once a minute. A failed launch check opens the local Pi. Two
consecutive failed checks while the primary is active switch the window to the
local Pi. If the primary returns while local work is open, **Server → Use
Primary** switches back after checking reachability.

The app retains separate WebKit stores for the primary and local Pi. The local
store persists across launches on macOS 14 and later; macOS 13 uses in-memory
local state. The app does not copy sessions or stop a server. A network
partition can leave work running on the primary while the local Pi starts.
Review work on both before repeating an action with external effects.

Primary sign-in is optional. With no helper configured, **Server → Sign In…**
opens the primary server's normal sign-in page. To issue a one-use owner link,
provide a private executable path in the app's
preferences:

```sh
defaults write org.hypercarrier.ampi-roam primarySignInHelper -string /absolute/path/to/owner-link-helper
```

The app starts that executable with no arguments. It provides the configured
primary origin in `AMPI_PRIMARY_ORIGIN`, captures standard output privately,
and accepts only a one-use Pi Roam owner link from that same HTTPS origin.
Standard error is discarded. Keep private host names and SSH details in the
helper on the user's machine. When no helper is configured, use the server's
normal sign-in flow in the WebView.

To clear the primary, use **Server → Configure Primary…** and save an empty
value. Local-only use remains available.
