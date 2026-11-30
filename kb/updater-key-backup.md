---
name: updater-key-backup
description: The owner keeps backups of the updater signing key (3FE8124B0ECD4971) in safe places of their own
metadata:
  type: user
---

The owner keeps backups of the updater signing key (3FE8124B0ECD4971) and its passphrase in safe places they can reach. They chose not to name the places (answered 2026-11-30).

**Why:** losing the key breaks updates for every install. Plan task 4.1 asked for the backup to be recorded.

**How to apply:** do not ask again where the backup is. If the key is ever lost or rotated, ask the owner to restore it from their backup. Never read `~/.tauri/lydra.key` or print key material.
