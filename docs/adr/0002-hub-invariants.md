# 0002. lydrad is the only hub store writer, agent tokens cannot approve jobs, and Lydra never needs user-folder access

Status: accepted · Date: 2026-12-19

## Invariants

- **Only lydrad writes the hub store.** Clients change it only through the API. Wrong code: the window or `lydra-cli` editing `job.json`, `config.json` or `history.jsonl` directly.
- **Jobs added through the CLI, MCP or a remote client start `pending`.** Only an owner-token request approves or enables a job. Wrong code: an agent-token route, or a `POST /v1/jobs` body field, that sets `state` to `enabled`.
- **Every API request needs a token, the local socket included.** Tokens are compared in constant time. HTTPS is off by default on macOS. Wrong code: a "local socket is trusted" bypass, or `==` on token strings.
- **Lydra's own code never reads protected user folders** (Desktop, Documents, Downloads, Pictures, Movies, Music, iCloud Drive). On macOS, job children are spawned with responsibility disclaimed (`responsibility_spawnattrs_setdisclaim`, found with `dlsym`) when the system allows it. Wrong code: a default log or work path in one of those folders, or a plain spawn when the symbol exists.
- **Secrets live only in `secrets.json`, `clients/hosts.json` and the token files `owner.token` and `agent.token`** (all mode 600). Token hashes, not tokens, sit in `secrets.json`; the token files hold the plaintext for the local window and CLI. Job env values sit in `jobs/<name>/job.json` (mode 600). That file is not a secret store: the API shows env values to the owner token only and masks them for agent tokens. Tokens never reach a log, the Docker log included. Errors log the kind only. Wrong code: `{:?}` on a request, a config or a reqwest error that holds a URL with a bot token; a channel or client HTTP client that follows redirects (it would resend the secret to the host a redirect names); a token taken from a command-line argument.
- **Network calls go only to the update endpoint, user channels and the user's own hosts.** Claude tokens and cookies are never read (ADR 0001).
- **A live session is stopped with SIGTERM only,** after a pid and start-time recheck. Detection fails closed. Wrong code: SIGKILL, or a stop by pid alone.

## Where it lives

- `hub/src/`: store, history, channels, secrets, scheduler, runner, API and auth.
- `src-tauri/src/hub_view.rs`: the window's only path to the hub, through `hub::client` (local socket, or pinned HTTPS with a stored token).
- `src-tauri/src/daemon.rs`, `src-tauri/src/adopt.rs`: Mac daemon install and adopted launchd labels.
- `src-tauri/src/claude/sessions.rs`, `src-tauri/src/system_ops.rs`: live sessions and their stop.
- ADR 0001 (amended 2026-12-19): network and platform rules.
