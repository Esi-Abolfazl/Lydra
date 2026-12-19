---
name: sealed-signature-for-login-item
description: The release bundle needs a sealed ad-hoc signature (signingIdentity "-"), or macOS refuses to register lydrad
metadata:
  type: feedback
---

`tauri.conf.json` keeps `bundle.macOS.signingIdentity` set to `"-"`. Without it the bundle has only linker signatures and no `_CodeSignature`, and `SMAppService.register` fails with code 3 (`kSMErrorInvalidSignature`). The window then says lydrad was not found.

**Why:** 0.2.0 shipped unsealed and the hub never started after the update. The P0 probe had passed because its test app was signed as a whole bundle, so the probe did not match the release.

**How to apply:** before a release that touches bundling, run `codesign -vv --deep --strict` on the built `Lydra.app`. It must say "valid on disk" and "satisfies its Designated Requirement". A probe for a release path builds the app the way the release does.
