# Lydra

Tray app that runs several Claude desktop accounts and keeps their sessions in sync. This glossary fixes the canonical domain terms.

## Language

**Account**:
One Claude desktop sign-in that Lydra manages. It has an id, a name and a data dir. Its uuid comes from `lastKnownAccountUuid` in `<dataDir>/config.json`.
_Avoid_: profile, user

**Root**:
The folder tree of one account inside its data dir: `claude-code-sessions/<acct>/<org>/`. Sync reads and writes records in roots.
_Avoid_: workspace, folder (bare)

**Record**:
One session file, `local_<uuid>.json`, in a root. A `deleted_<uuid>` marker means the session was deleted.
_Avoid_: session file, entry

**Scratch area**:
The folder `scratch-workspaces/<acct>/<org>/` that holds a session's working files. Sync shares it between accounts with links.
_Avoid_: temp folder, sandbox

**Frame**:
The color and label file `frames/<uuid>.json` that usage-band draws around an account's window. Lydra reads and writes it.
_Avoid_: border, theme

**Limits**:
The usage rows of an account (5-hour and weekly use, reset times) from usage-band's `limits/<uuid>.json`. Without usage-band, Lydra reads `plan-usage-history.json`.
_Avoid_: quota, usage (bare)
