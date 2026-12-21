# Compaction threshold

This Pi Roam worker plugin sets Durable's run-wide background compaction
threshold to 32,768 tokens below the blocking threshold. It uses no
provider-specific model IDs. Per-conversation compaction choices still take
precedence according to Pi Roam's normal settings rules.

The plugin is part of the portable AmPi Roam source bundle. Its files are
listed and checked by `portable/bundle-manifest.json` before installation.
