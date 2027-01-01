# Project knowledge base

What this project has learned: the owner's answers, rules they set, and mistakes not to repeat. Read it at the start of any work in this repo and before asking the owner anything. When an answer, a correction or a repeated problem comes up, add one file here (Claude memory format) and a line below.

## Owner's answers
- [Updater key backup](updater-key-backup.md) · the owner keeps it in safe places of their own; don't ask again
- [Rune and web view memory](rune-and-webview-memory.md) · Rune not adopted; the hidden window keeps its web view

## Rules and choices
- [No tokens, ever](no-tokens.md) · no Claude tokens or cookies; network only to the updater, user channels and the user's own hosts
- [Expanded row hides its summary](expanded-row-hides-summary.md) · only for a row that expands in place; a selected row beside its details keeps its meters
- [No unasked band changes](no-unasked-band-changes.md) · change Lydra Band only when asked for it
- [Lydra Band pane and tooltips](lydra-band-pane-and-tooltips.md) · no card tooltips, no small pane form; log what the app sends before building for it

## Mistakes not to repeat
- [Unix-only tests need a gate](unix-only-tests.md) · symlinks, file modes, / paths or scratch paths: add #[cfg(unix)] before a push
- [Wine is not Windows](wine-is-not-windows.md) · a Wine pass proves little; locks, installers and banners need a real Windows runner
- [Try it in the real Claude window](try-in-real-claude.md) · a file Claude writes may be only a copy; prove a new write there before a release
- [Sealed signature for the login item](sealed-signature-for-login-item.md) · keep signingIdentity "-"; check codesign --strict before a release
- [Icons come from Lucide](icons-from-lucide.md) · sketches too; a hand-drawn gear read as a light/dark switch twice
- [Tool version in both files](tool-version-both-files.md) · plugin.json and hooks/version.ts, run scripts/tool-version.sh
- [Lydra Band share check](lydra-band-share-check.md) · test the rates against the bars alone (about 6 to 1); add promotions to PROMOS

## Reference
- [CI Node version](ci-node-version.md) · newest LTS Node; can fail where the local Node passes
- [Run the tool tests](run-tool-tests.md) · claude plugin test tools/lydra-band; the rest is the CI job `tools`
- [Dev mod gets default options](dev-mod-gets-default-options.md) · use /lydra-band frame to test frames
- [macOS runner queue timeout](macos-runner-queue-timeout.md) · 15m "not acquired by Runner" is GitHub, not code
- [Built-in tools always update](tools-always-update.md): no update switch or button for them; first-launch text is one short line per tool
- [Band clicks need no Client](band-clicks-need-no-client.md): three causes of text over the band: a Client that misses its deadline, the alt of a loading picture, and a Button's label put into an empty alt
- [Screens for people](screens-for-people.md) · plain, friendly text with a small dose of ADHD; each kind of fact looks different, separate lists, mixed shapes
