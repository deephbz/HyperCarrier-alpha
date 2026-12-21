---
purpose: Help a new owner install and use the AmPi Roam extension.
scope: The portable Pi Roam plugin, local server setup, and optional Mac Dock client.
---

# AmPi Roam

AmPi adds session review, search, reports, usage, team activity, and conversation
navigation to Pi Roam. It runs as the `hc.ampi` plugin on a Pi Roam server.

## Set up a local server

Follow [portable setup](portable/README.md) to install a private Pi Roam
instance and this plugin on macOS or Linux. It keeps its sessions and provider
sign-ins in the local Pi data directory. Choose and configure providers in Pi
Roam after first sign-in.

## Optional Mac app

[Mac Dock client](macos/README.md) describes the small native window for local
and remote Pi Roam servers. The app does not include Pi Roam or provider
credentials.

## Source and release

This directory contains the plugin runtime source. The Alpha release also
includes the portable and macOS setup guides. Host-specific network settings
belong in each owner's private configuration.
