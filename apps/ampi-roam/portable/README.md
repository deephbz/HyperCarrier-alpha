# Portable AmPi Roam

This folder provides a local Pi Roam CLI for an HC or HC-alpha checkout. It
uses the upstream Pi Roam source pinned in `upstream.lock` and installs both
`hc.ampi` and `hc.compact-threshold` from this checkout. It does not need this
repository's Git history or any private HC checkout.

## Requirements

- macOS or Linux with Bash, `curl`, `tar`, and either `shasum` or `sha256sum`
- Node.js 26.3.1 or newer and its `npm` command

## Install

From this folder, run:

```sh
./install.sh
```

The installer downloads the pinned upstream source archive, checks its SHA-256
digest, and installs npm dependencies with lifecycle scripts disabled.
It builds the provider schema and model catalog from that pinned source, then
installs the checksummed `hc.ampi` and `hc.compact-threshold` plugins into Pi
Roam's native config directory for the separate Pi named `ampi-local`, then
runs `pi-roam plugin check` against both installed copies. The source checkout
and downloaded runtime live in separate places. Sessions, sign-in, settings,
and provider credentials stay in Pi Roam's normal per-Pi directories.

The installer adds `~/.local/bin/ampi-pi-roam` as a symlink to this checkout's
launcher. The dock app can use this path through its `piRoamCLI` preference.
The command name avoids replacing an official `pi-roam` command. The wrapper
prints only the pinned CLI's normal result to standard output, including the
one-use loopback owner URL expected by the dock app. Setup progress and errors
go to standard error.

The wrapper defaults to the independent named Pi `ampi-local`:

```sh
~/.local/bin/ampi-pi-roam start
~/.local/bin/ampi-pi-roam status
~/.local/bin/ampi-pi-roam stop
~/.local/bin/ampi-pi-roam --pi another-local-pi start
```

The dock app can pass `--pi <name>` when its local Pi name preference is set.
You can set `AMPI_ROAM_HOME` to move the downloaded source and npm install, or
`AMPI_LOCAL_PI_NAME` to change the wrapper's default name. Pi Roam still
chooses the named Pi's standard data and config directories.

## Local setup and limits

The first local Pi is independent and starts without another server's session
history. Sign it in and configure a model through Pi Roam before you need it.
This package contains no account credentials, model IDs, hostnames, network
settings, or private values. It does not replicate sessions from another
server.

To refresh the CLI or plugin after pulling an HC/HC-alpha update, run
`./install.sh` again from this folder. The installer preserves an older copy
of its own plugins outside the active Pi plugin directory when replacing it.
