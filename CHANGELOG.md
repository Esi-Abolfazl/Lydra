# Changelog

All notable changes to Lydra are documented here.

Format: one `## [version]` heading per release. The lines under it, until the next heading, are that release's notes.

## [0.1.1]

## What's new

- No changes you will see. This release checks that automatic updates work end to end.
- Corrected the 0.1.0 notes: reset times and the shared frame need usage-band, and sync copies new sessions into an open window but never overwrites one.

## [0.1.0]

## What's new

- Run several Claude desktop accounts side by side. Add an account, open it, and each one keeps its own window.
- Sessions sync between accounts on a timer you set in Settings (macOS only for now). Sync never overwrites a session while its Claude window is open.
- See the limits of each account: 5-hour and weekly use. With usage-band, Lydra also shows reset times and the per-model split; without it, Lydra reads Claude's own usage history.
- Give each account a color and a label. With usage-band, the same frame appears around usage-band's band in that account's window.
- Tray menu with your accounts, a sync-now item and quit.
- Settings: show in Dock (macOS), open at login, install updates automatically, sync interval.
- Automatic updates. On Windows an update installs when you quit.
- Lydra reads local files only. It never reads or sends Claude tokens. The update check is its only network call.

## More info

- Project skeleton: Tauri 2, React, Vite, pnpm, CI matrix.
- Release workflow for macOS (Apple Silicon and Intel), Windows and Linux.
