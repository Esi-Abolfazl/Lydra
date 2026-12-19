# Probes for the background hub (2026-12-19)

## P0.1 Menu bar title
- Tauri 2.13.1 docs: `TrayIcon::set_title` sets text beside the icon. Windows: unsupported. Linux: shown only with an icon.
- Verdict: use it for the unread count on macOS. Render check in P7.4.

## P0.2 Banner and folder access from launchd
- An ad-hoc signed test binary ran under a LaunchAgent. `osascript` banner: shown, no prompt.
- Run 1 read `~/Documents` without a prompt. After a rebuild (new cdhash), run 2 blocked on "probe would like to access files in your Documents folder".
- Verdict: macOS ties folder access to the responsible binary. An ad-hoc signed `lydra-cli` changes hash on each update, so a wrapped job would stall on this prompt after every update.
- Fix: `lydra run` spawns its child with responsibility disclaimed (`posix_spawnattr_setresponsible_np`), as Claude does through `Claude.app/Contents/Helpers/disclaimer`. The child then keeps its own grants. Prove it with the same probe before P3.

## P0.3 Live session mapping
- Each session runs `<dataDir>/claude-code-fixed/<x>/claude.app/Contents/MacOS/claude --args-from-env`, under `Helpers/disclaimer`, under the account's `Claude --user-data-dir=<dataDir>`.
- Its environment holds `CLAUDE_CODE_HOST_SESSION_ID=local_<uuid>`, the record file name in `<dataDir>/claude-code-sessions/<acct>/<org>/`. The record has `title` and `cwd`.
- Verdict: account from the binary path or parent, title from the record. Read only that one variable: the environment can hold secrets. Never log or store any other value.

## P0.4 MCP SDK
- `rmcp` 3.16.0 is current and needs Rust 1.88 (toolchain here: 1.96).
- A 25-line stdio server (`#[tool_router(server_handler)]`, `Parameters<T>`, `serve(stdio())`) answered `initialize`, `tools/list` and `tools/call` over piped JSON-RPC. The input schema comes from the Rust struct.
- `transport-io` is not a default feature. Default features pull `chrono`, which carries RUSTSEC-2026-0543.
- A hand-written loop is 0.5 MB instead of 3.9 MB, but has no schema, validation or spec tracking.
- Verdict: `rmcp` with `default-features = false, features = ["base64","macros","server","transport-io"]`. Tauri already brings tokio.

## P0.5 Disclaim spawn
- `posix_spawnattr_setresponsible_np` does not resolve on this macOS. Claude's `Helpers/disclaimer` imports `responsibility_spawnattrs_setdisclaim` (`nm -u`). `dlsym(RTLD_DEFAULT, ...)` finds it from an ad-hoc signed binary.
- Without disclaim, a child `ls ~/Documents` inherited the parent's grant. With disclaim, the child got "Operation not permitted" and no prompt, run from a shell and run under launchd.
- Verdict: lydrad spawns jobs with `responsibility_spawnattrs_setdisclaim(attr, 1)`. Lydra is never asked. A job that needs a protected folder fails with EPERM, and the user grants that job's own binary in System Settings (README). Fallback when the symbol is missing: normal spawn plus the protected-path warning.

## P0.6 Login registration
- An ad-hoc signed test app (no team id) registered a bundled agent with `SMAppService.agent(plistName:)`. Status: Enabled, no approval step. The agent ran within 8 s.
- launchd stores a bundle-relative program (`BundleProgram`), not an absolute path. After the app moved, `kickstart -k` ran the agent from the new location.
- Verdict: lydrad registers through SMAppService with its plist in `Contents/Library/LaunchAgents/`. No plist in `~/Library/LaunchAgents`, no translocation path written. Not checked: reboot, and a quarantined (downloaded) copy. Check both at release (P8.4).

## P0.7 Linux build in Docker
- A probe with tokio 1.54, axum 0.8 (http1, json), rustls 0.23 (ring), tokio-rustls 0.26 (ring), rcgen 0.14 (ring), reqwest 0.13 (`default-features = false, features = ["rustls-no-provider","http2"]`) built natively for linux/arm64 in `rust:1-slim`, with no cmake or clang.
- reqwest 0.13's default `rustls` feature pulls aws-lc-rs; `rustls-no-provider` avoids it. Call `rustls::crypto::ring::default_provider().install_default()` at start. The runtime needs `ca-certificates` (platform verifier).
- Runtime `debian:bookworm-slim` with tini, non-root uid 1000: HTTP and HTTPS (rcgen self-signed) answered; an outbound HTTPS call worked. Image: 34.5 MB content.
- Cold arm64 build: 11 min under OrbStack. amd64 under emulation was not tried. Verdict: CI builds each arch on a native runner with a cargo cache (P5.2).
