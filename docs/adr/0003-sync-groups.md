# 0003. Sync groups decide which accounts sync

- **Status:** accepted
- **Date:** 2026-12-20
- **Deciders:** owner

## Context

Sync copied sessions between every account. The owner wants accounts that only show limits, and accounts that sync with some others only. A global on/off setting does neither.

## Decision

- `accounts.json` is version 2. Each account has an optional `group` (a text name). Accounts with the same group, compared by trimmed lowercase name (`group_key`), sync only with each other. An account with no group never syncs.
- One pass takes one lock and one state load. It resolves only grouped accounts, then syncs each group with 2 or more resolved accounts, one after the other.
- A version 1 file loads with every account in the group "Main" (in memory; the next save writes version 2). Files before version 2 synced every account. Accounts imported from agent-setup also start in "Main". New accounts start with no group.
- Moving an account into a group copies its sessions to the other accounts of that group on the next pass.
- The Accounts tab shows one section per group (payload order), then "Not synced". An open account has a "Move to" menu: "Not synced", each group, "New group…". Moving into a group that has other accounts asks first. Moving to "Not synced" does not.
- A paused root (layout changed) pauses the whole pass, every group included. A group error stops the pass (fail closed).
- Downgrade: an older Lydra reads `group` as an unknown field and syncs every account, so everyone is back in one group.

## Alternatives considered

- **A global "Sync sessions" setting** : cannot keep some accounts out of sync.
- **One lock and state file per group** : more files and more chances to deadlock, for no gain at this scale.

## Consequences

**Positive:** accounts can be limits-only, or split into separate sync sets.

**Negative / accepted trade-offs:** a paused root in one group pauses the others. Scratch links the old all-accounts sync made can still point across groups.

**Follow-ups:** `.claude/handoffs/2026-12-20-cross-group-scratch-links.md`.
