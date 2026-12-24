---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: ["src/App.css","src/tokens.css","src/components/Accounts.tsx","src/components/AccountDetails.tsx","src/components/NeedsYou.tsx","src/components/Notifications.tsx","src/components/Jobs.tsx","src/components/Sessions.tsx","src/components/Channels.tsx","src/components/Machines.tsx","src/components/HubViews.tsx","src/components/Settings.tsx"]
---

# Lydra app window

- **Scope:** every place in the window: Accounts, Needs You, Notifications, Jobs, Sessions, Channels, Machines, Settings.
- **Mode:** operate. **Audience, job, proof:** `docs/design/context-lydra.md`.
- **Constraints:** macOS, Windows, Linux; light and dark; 400 to 1400 px wide; meter colors match usage-band; no Claude tokens, ever.
- **Structure:** `.claude/redesign/lydra-2026-12/structure.md` and `wireframe-a.md`, `-b.md`, `-c.md`.
- **Chosen sketch:** `.impeccable/mocks/decision/canon.html`. This file and the structure files above stay on the owner's Mac, not in git.

## Direction contract

- **THESIS:** Lydra reads as a tool that came with the Mac: a source list, a list and details, with one place that says what needs you. It refuses the dark ops dashboard with cards per type.
- **OWN-WORLD:** System font. Gray sidebar, white list and details. Saffron is a fill with ink text, only for the current place, the selected row, the main button and switches. Never saffron text, badges or thin lines on light. Grouped rounded boxes with hairlines. The ink two-dragon mark sits beside the window buttons. Warnings are clay red with an icon and words.
- **STORY:** The owner sees which account to open and whether anything waits, opens it, or decides it in the details, and leaves.
- **FIRST VIEWPORT:** 960 x 680. Sidebar 200, Accounts list 360 with rows of about 73, details 400: limits box first, facts box second, and the saffron Open button pinned across the bottom.
- **FORM:** The category standard ("Classic Mac app"), picked by the owner on the decision page over list position 3 (music score) and 1 (airport signs). seed:5a09c5b184013470
- **FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
