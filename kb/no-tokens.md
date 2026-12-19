---
name: no-tokens
description: Lydra never touches Claude tokens or cookies; network calls go only to the updater, user channels and the user's own hosts
metadata:
  type: feedback
---

Lydra never reads, copies, stores or sends Claude tokens or cookies. It asks for no Claude sign-in.

Network calls go only to the update endpoint, the user's channels (Telegram, webhooks) and the user's own hosts (other lydrad instances). The owner lifted the old "only the update check" rule for these on 2026-12-19 (ADR 0001, amended).

**Why:** the owner set this as a hard rule in the plan (Owner's decisions).

**How to apply:** reject any feature that needs a Claude token or cookie, or a network call to any other place. Read limits from local files only. Hub secrets (channel secrets, agent and owner tokens) live only in `secrets.json`, `clients/hosts.json`, `owner.token` and `agent.token` (all mode 600) and never reach a log (ADR 0002).
