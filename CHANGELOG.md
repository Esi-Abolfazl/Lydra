# Changelog

All notable changes to Lydra are documented here.

Format: one `## [version]` heading per release. The lines under it, until the next heading, are that release's notes.

## [Unreleased]

## What's new

- Run several Claude desktop accounts side by side. Add an account, open it, and each one keeps its own window.
- Sessions sync between accounts on a timer you set in Settings (macOS only for now). Sync never writes while Claude runs.
- See the limits of each account: 5-hour and weekly use, with reset times. Lydra reads usage-band's files when they exist, and Claude's own history when they do not.
- Give each account a color and a label. Lydra writes the frame file that usage-band draws around the window.
- Tray menu with your accounts, a sync-now item and quit.
- Settings: show in Dock (macOS), open at login, install updates automatically, sync interval.
- Automatic updates. On Windows an update installs when you quit.
- Lydra reads local files only. It never reads or sends Claude tokens. The update check is its only network call.

## More info

- Project skeleton: Tauri 2, React, Vite, pnpm, CI matrix.
- Release workflow for macOS (Apple Silicon and Intel), Windows and Linux.
