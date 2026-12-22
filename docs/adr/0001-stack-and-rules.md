# 0001. Stack and ground rules

- **Status:** accepted
- **Date:** 2026-11-29
- **Deciders:** the owner

## Context

People with several Claude accounts run the Claude desktop app once per account, each with its own data folder. Their sessions stay apart, and each account's limits live in a different place. Existing tools switch one account in and out, or route requests through a proxy. Lydra runs the accounts side by side instead.

The app must run on macOS, Windows and Linux, live in the tray, start at login and update itself.

Amended 2026-12-19: Lydra also becomes the background hub for the owner's scripts and agents. A headless daemon, lydrad, records and delivers notifications and runs jobs. It runs on macOS and in Docker. The window views it. ADR 0002 holds the hub's invariants.

## Decision

- **Stack:** Tauri 2 with a Rust core and a React UI, built with pnpm and Vite.
- **Claude only, for accounts.** The Claude-specific code sits in one Rust module. There is no adapter layer for other clients. The hub (`hub/` crate) is not Claude-specific and holds no Claude code.
- **No tokens, ever.** Lydra never reads, copies, stores or sends Claude tokens or cookies. It asks for no Claude sign-in. Usage comes from files on disk.
- **Network calls.** Lydra calls only the update endpoint, the channels the user configures (Telegram, webhooks) and the user's own hosts (other lydrad instances). Amended 2026-12-19: before the hub, its only network call was the update check.
- **Companion to usage-band.** Lydra works alone. When the usage-band mod is installed, Lydra reads its limits and frame files for reset times, the model-scoped weekly limit and the shared account frame.
- **Fail closed.** If Lydra cannot tell whether a Claude window runs, it treats every window as running and writes nothing. Amended 2026-12-22: sync lists the windows again before each update, move or delete of a session, because a window can open during a pass.
- **Session backups.** Sync saves a session before it overwrites it. Added 2026-12-22: it keeps the newest 10 backups per session and account, for at most 30 days. Before, 30 days was the only limit, and one busy session collected 735 copies. The cost: a very active session has less time to go back.
- **Platforms.** macOS has full sync in v1. Windows and Linux ship with sync off until a spike confirms Claude's folders and launch behaviour there. lydrad runs on macOS (LaunchAgent) and in a Linux Docker image. The Windows and Linux app builds compile the hub client out.

## Alternatives considered

- **Electron:** mature updater and tray, but about 150 MB per app and heavy memory use.
- **Wails (Go):** could reuse Go code from similar tools, but has no official updater or autostart.
- **Native per OS (Swift, WinUI, GTK):** best look on each OS, but three codebases to keep in step.
- **Read usage with the account's token:** gives live numbers without the mod, but breaks the no-tokens rule and needs risky access.

## Consequences

**Positive:**

- One codebase for three OSes, and a small app.
- Users give Lydra no credentials, so a bug or a leak in Lydra cannot expose an account.
- Fail-closed detection protects running Claude windows from writes.

**Negative / accepted trade-offs:**

- Without usage-band, limits show only percentages from Claude's local history, with no reset times.
- Linux tray icons may not deliver click events on every desktop.
- Windows and Linux users get no sync until the spike passes.

**Follow-ups:**

- Run the Windows and Linux spike (plan task 0.3) when a Windows machine is available.
