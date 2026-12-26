# Project knowledge base

What this project has learned: the owner's answers, rules they set, and mistakes not to repeat. Read it at the start of any work in this repo and before asking the owner anything. When an answer, a correction or a repeated problem comes up, add one file here (Claude memory format) and a line below.

## Owner's answers
- [Updater key backup](updater-key-backup.md) · the owner keeps it in safe places of their own; don't ask again
- [Rune and web view memory](rune-and-webview-memory.md) · Rune not adopted; the hidden window keeps its web view

## Rules and choices
- [No tokens, ever](no-tokens.md) · no Claude tokens or cookies; network only to the updater, user channels and the user's own hosts
- [Expanded row hides its summary](expanded-row-hides-summary.md) · an open row drops the mini meters its details repeat

## Mistakes not to repeat
- [Unix-only tests need a gate](unix-only-tests.md) · symlinks, file modes, / paths or scratch paths: add #[cfg(unix)] before a push
- [Try it in the real Claude window](try-in-real-claude.md) · a file Claude writes may be only a copy; prove a new write there before a release
- [Sealed signature for the login item](sealed-signature-for-login-item.md) · keep signingIdentity "-"; check codesign --strict before a release
- [Icons come from Lucide](icons-from-lucide.md) · sketches too; a hand-drawn gear read as a light/dark switch twice

## Reference
- [CI Node version](ci-node-version.md) · newest LTS Node; can fail where the local Node passes
