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
- Each group on the Accounts tab has an options button. It opens a panel with one row per group setting; a new group setting goes there. A group can be renamed in it. Its accounts, its environment switch and its sync history stay. The name of another group is refused, because that would merge the two. The rename holds the sync locks, so no pass runs during it.
- Amended 2026-12-25: an account that leaves a group gets its own copy of each scratch folder and chat history it shared by link with that group. Every pass checks all accounts for such links, also when no group is left to sync. The split waits while either window is open. The link stays until the copy is complete. A dead link across groups is removed.
- A paused root (layout changed) pauses the whole pass, every group included. A group error stops the pass (fail closed).
- Amended 2026-12-23: each group has a "Sync environments" switch in its options panel, off by default. With it on, the group also shares the saved environments of Claude's new-session menu. The list has no delete markers, so `environments.json` keeps the shared list of each group and what each account held after the last pass. The difference is the user's change.
  - Claude keeps the list in its browser storage (LevelDB, key `persisted.ccd-session-presets.<login>`) and copies each change to `ccd-session-presets.json`. It loads that file only once per login, so a write to the file alone is undone at the next start. Lydra reads the file while a window is open and the browser storage when it is closed, and writes both.
  - Claude saves the file at once and its browser storage some seconds later. An environment that only the file has survives, so a crash of Claude is no delete. A list that did not arrive because a window opened is no delete either.
  - Lydra writes only while that window is closed, and backs up the list first. Claude saves its whole list at once, so an open window would undo the write.
  - A write to the browser storage adds one record to the end of LevelDB's log. No other entry is decoded beyond the data blocks and log that can hold this key, and none is kept or logged. Any part Lydra does not know (format, version, a half-written log) stops the write.
  - Model, effort and fast mode stay with the account. Claude sets them to what suits the login when its window opens, so a shared choice would undo the pick of another account. A new environment arrives with the choice it was made with.
  - An edit in one account beats a delete in another. The newest file wins a key that two accounts changed.
  - A list that lost every known environment at once (2 or more) counts as a reset by Claude. Lydra restores it and deletes nothing in the other accounts.
  - An account that leaves a group is forgotten, and turning the switch off forgets every account of that group. After that the lists are joined and nothing is deleted.
  - Claude saves at most 200 environments and 512 KB per login. Lydra never writes past that: what does not fit waits in the shared list, and nothing an account has is cut.
  - `settings.json` keeps the keys of the groups that are on (`environmentGroups`). A key goes when no account has that group, so a new group of the same name starts off.
  - Only `local` environments sync. Cloud and Remote Control ones belong to a login, and SSH ones need a connection saved in that window. Environment variables never sync: they can hold tokens (ADR 0001).
- Downgrade: an older Lydra reads `group` as an unknown field and syncs every account, so everyone is back in one group.

## Alternatives considered

- **A global "Sync sessions" setting** : cannot keep some accounts out of sync.
- **Write only `ccd-session-presets.json`** : tried first. Claude ignored it, because each login had already loaded the file once.
- **A LevelDB library** : opening the database rewrites its files. One added record leaves the rest as it is.
- **A "Copy environments" button** : simpler, but edits and deletes do not carry over.
- **One lock and state file per group** : more files and more chances to deadlock, for no gain at this scale.

## Consequences

**Positive:** accounts can be limits-only, or split into separate sync sets.

**Negative / accepted trade-offs:** a paused root in one group pauses the others. A link to an account that was removed from Lydra stays, because its group is no longer known. A user who deletes 2 or more environments down to none between two passes gets them back.
