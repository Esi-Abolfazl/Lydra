---
name: try-in-real-claude
description: A write to a Claude file is proven only in a real Claude window; prove it before the release
metadata:
  type: feedback
---

The first build of 0.6.0 wrote saved environments to `ccd-session-presets.json`. All tests passed, and it did nothing: Claude keeps the list in its browser storage and loads that file only once per login. The release was replaced under the same number on 2026-12-23.

**Why:** the fixture tests proved what Lydra wrote, not what Claude reads.

The second build then nearly overwrote the model and effort picks of one account: Claude changes them by itself when a window opens.

**How to apply:** compare the lists before and after a real start, field by field. Before a release that writes a new Claude file or key, read in Claude's own code who loads it and when. Then ask the owner to try it in a real window: open, look, quit, open again. Back up first.
