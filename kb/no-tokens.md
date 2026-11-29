---
name: no-tokens
description: Lydra never touches Claude tokens or cookies; its only network call is the update check
metadata:
  type: feedback
---

Lydra never reads, copies, stores or sends Claude tokens or cookies. It asks for no sign-in. Its only network call is the update check.

**Why:** the owner set this as a hard rule in the plan (Owner's decisions).

**How to apply:** reject any feature that needs a token, a cookie or a new network call. Read limits from local files only.
