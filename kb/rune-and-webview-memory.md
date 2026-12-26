---
name: rune-and-webview-memory
description: Rune was checked and not adopted; the hidden window keeps its web view, and the owner leaves that as is
metadata:
  type: project
---

Checked 2026-12-25: Lydra does not move to Rune (github.com/anomalyco/rune). It means a full UI rewrite, it is pre-release, and its tray menu items have no icons, so the usage rings would be lost.

The hidden window's web view held about 124 MB of about 175 MB. It stays alive because it builds the Needs You list for the tray and runs the timed update check. The owner was offered a move of that work to Rust, so the window could close fully. They chose to leave it as is.

**Why:** the owner's decision (2026-12-25).

**How to apply:** do not propose either change again unasked. Look at Rune again only when it has a stable release and icons on tray menu items, or when the owner raises it.
