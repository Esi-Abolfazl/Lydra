# 0001. Stack and ground rules

- **Status:** accepted
- **Date:** 2026-11-29
- **Deciders:** the owner

## Context

People with several Claude accounts run the Claude desktop app once per account, each with its own data folder. Their sessions stay apart, and each account's limits live in a different place. Existing tools switch one account in and out, or route requests through a proxy. Lydra runs the accounts side by side instead.

The app must run on macOS, Windows and Linux, live in the tray, start at login and update itself.

## Decision

- **Stack:** Tauri 2 with a Rust core and a React UI, built with pnpm and Vite.
- **Claude only.** The Claude-specific code sits in one Rust module. There is no adapter layer for other clients.
- **No tokens, ever.** Lydra never reads, copies, stores or sends Claude tokens or cookies. It asks for no sign-in. Its only network call is the update check. Usage comes from files on disk.
- **Companion to usage-band.** Lydra works alone. When the usage-band mod is installed, Lydra reads its limits and frame files for reset times, the model-scoped weekly limit and the shared account frame.
- **Fail closed.** If Lydra cannot tell whether a Claude window runs, it treats every window as running and writes nothing.
- **Platforms.** macOS has full sync in v1. Windows and Linux ship with sync off until a spike confirms Claude's folders and launch behaviour there.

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
