# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

A web interface in a Tauri 2 window: macOS first, also Windows and Linux without the background hub (`docs/adr/0001-stack-and-rules.md`).

## Users

See `docs/design/context-lydra.md`. That file owns users, jobs and stance.

## Product Purpose

Lydra runs several Claude desktop accounts side by side, keeps their sessions in step and shows how much each has left. It is also the background hub of the owner's scripts and agents. Success: a glance answers which account to use and whether anything needs the owner.

## Positioning

The accounts run side by side in their own windows, with no sign-in, token or proxy in Lydra.

## Operating Context

It lives in the menu bar and sits next to the Claude windows it manages. The window opens at 960 by 720 px with a sidebar, a list and details side by side. Below 900 px the sidebar becomes a menu in the title, and below 680 px it is one column, down to 400 px. Light and dark follow the system.

## Capabilities and Constraints

- What it does: `README.md`. Terms: `CONTEXT.md`. Channel rules: `docs/adr/0004-channel-defaults-and-source-exceptions.md`.
- The hub shows on macOS only. Without it, accounts and settings must stand alone.
- Limit meter colors match usage-band, so they do not follow the brand.
- An expanded or selected account does not repeat its small meters (`kb/expanded-row-hides-summary.md`).

## Brand Commitments

- Name: Lydra.
- Mark: "Lydra Duet", two dragons in ink on a saffron tile (`public/lydra-app-icon.svg`).
- Saffron and ink are the accent of the interface. Neutrals stay calm. Warnings must look clearly different from the accent.
- References the owner named: native macOS tools (System Settings, Things, Tailscale) and Claude desktop.

## Product Principles

1. State first, controls second.
2. A decision shows its evidence: the exact command, the exact change, who asked.
3. Related things link: a failed notice leads to its job, a failed delivery to its channel.
4. A place holds things that change. Settings holds preferences.
5. The same action has one name and one place everywhere.

## Accessibility & Inclusion

Text contrast 4.5:1, non-text 3:1. Status is never color alone. Everything works from the keyboard. Reduced motion is respected.
