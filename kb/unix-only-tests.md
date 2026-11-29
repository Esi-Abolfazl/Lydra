---
name: unix-only-tests
description: Tests that use symlinks, file modes, / paths or scratch paths need #[cfg(unix)], or the Windows CI build fails
metadata:
  type: feedback
---

A Rust test that uses `std::os::unix`, a symlink, a file mode, a `/`-separated path or a scratch path gets `#[cfg(unix)]`. Sync is off on Windows, so these paths never run there.

**Why:** Windows CI failed twice in a row on new tests that lacked the gate (`bf6ad76`, `db09546`). The Tauri build script cannot build for Windows on macOS, so CI is the first Windows check.

**How to apply:** before a push, grep the new tests for `std::os::unix`, `symlink`, `from_mode`, `scratch` and literal `/` paths. Each hit needs the gate on the test or its module.
