# Lydra · project notes

Tray app that runs several Claude desktop accounts side by side, syncs their sessions and shows their limits.

## Stack

- **Tauri 2** (Rust backend) and **React + Vite + TypeScript** frontend, the same as Qanary.
- Claude code lives in one module (`claude/`). There is no adapter interface.
- Lydra is a companion to usage-band. It works alone.

## Build / run

```bash
source "$HOME/.cargo/env"      # until the login shell picks up cargo
pnpm install                   # frontend deps
pnpm tauri dev                 # run the app (dev)
pnpm tauri build               # release bundle
pnpm check                     # tsc: app and test files
pnpm test                      # the CI gate: check, test:ui, test:rust
pnpm test:ui                   # frontend only: vitest run (jsdom)
pnpm test:rust                 # backend only: cargo test
```

## Testing

- **Backend** (`pnpm test:rust`): cargo unit tests.
- **Frontend** (`pnpm test:ui`): vitest and jsdom. The Tauri bridge is mocked in `src/test/setup.ts`.
- **CI** (`.github/workflows/verify.yml`): `pnpm test:rust` on macOS, Windows and Ubuntu. macOS also runs `pnpm check` and `pnpm test:ui`.
- Before you declare work done, run `pnpm test`.

## No tokens, ever

Lydra never reads, copies, stores or sends Claude tokens or cookies.

- It asks for no sign-in.
- Its only network call is the update check.
- Never add code that breaks this rule.

## Releases

- `.github/workflows/release.yml` runs on a `v*` tag. It checks the tag against `package.json`, `Cargo.toml` and `tauri.conf.json`, then builds and publishes.
- The updater pubkey in `tauri.conf.json` is the owner's minisign key `3FE8124B0ECD4971`. A release needs the repo secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (check with `gh secret list -R Esi-Abolfazl/Lydra`; names only). Never tag without both.
- `createUpdaterArtifacts` is on, so a local `pnpm tauri build` with bundles also needs `TAURI_SIGNING_PRIVATE_KEY` set.

## Rules for every phase

- Phases 1 to 5 run only against temporary fixture roots. No code under test touches the real Claude folders on this machine.
- Every task ports the Python self-test checks it owns, in the same task. `docs/parity/session-sync-checks.md` lists each Python check and its Rust test.
- Process detection fails closed. Any detection error means "every root is running", so nothing is written.
- Pin sync is not ported. Writing pins lost data.

## Conventions

- Keep the Rust backend small and commented.
- No em dashes or en dashes in any text.
- Docs use short sentences in active voice.

## ADRs

- Location: `docs/adr/`. Template: `docs/adr/_TEMPLATE.md`.
- Numbering: 4 digits, zero-padded, continuing from the highest file.
- A change that refines a decision amends that ADR. A new ADR is for a decision no ADR covers.

## Knowledge base

- `kb/MEMORY.md` holds the owner's answers, rules and mistakes not to repeat. Read it before you start work.
