# 0002. lydrad is the only hub store writer, agent tokens cannot approve jobs, and Lydra never needs user-folder access

Status: accepted · Date: 2026-12-19 · Amended: 2026-12-20 (pending changes, agent app tokens, Added by, notification details and delete, notification level and failed run)

## Invariants

- **Only lydrad writes the hub store.** Clients change it only through the API. Wrong code: the window or `lydra-cli` editing `job.json`, `config.json` or `history.jsonl` directly.
- **Jobs added through the CLI, MCP or a remote client start `pending`.** Only an owner-token request approves or enables a job. Wrong code: an agent-token route, or a `POST /v1/jobs` body field, that sets `state` to `enabled`.
- **Every API request needs a token, the local socket included.** Tokens are compared in constant time. HTTPS is off by default on macOS. Wrong code: a "local socket is trusted" bypass, or `==` on token strings.
- **Lydra's own code never reads protected user folders** (Desktop, Documents, Downloads, Pictures, Movies, Music, iCloud Drive). On macOS, job children are spawned with responsibility disclaimed (`responsibility_spawnattrs_setdisclaim`, found with `dlsym`) when the system allows it. Wrong code: a default log or work path in one of those folders, or a plain spawn when the symbol exists.
- **Secrets live only in `secrets.json`, `clients/hosts.json` and the token files `owner.token`, `agent.token` and `agents/<slug>.token`** (all mode 600). Token hashes, not tokens, sit in `secrets.json`; the token files hold the plaintext for the local window and CLI. Job env values sit in `jobs/<name>/job.json` and a pending change's `jobs/<name>/change.json` (both mode 600). That file is not a secret store: the API shows env values to the owner token only and masks them for agent tokens. Tokens never reach a log, the Docker log included. Errors log the kind only. Wrong code: `{:?}` on a request, a config or a reqwest error that holds a URL with a bot token; a channel or client HTTP client that follows redirects (it would resend the secret to the host a redirect names); a token taken from a command-line argument.
- **Network calls go only to the update endpoint, user channels and the user's own hosts.** Claude tokens and cookies are never read (ADR 0001).
- **A live session is stopped with SIGTERM only,** after a pid and start-time recheck. Detection fails closed. Wrong code: SIGKILL, or a stop by pid alone.

- **An agent never changes an approved job.** An agent-token edit on an enabled or disabled job writes only `change.json`; load, state check and write happen under one `hub.jobs` guard. An owner edit writes `job.json` and drops a waiting change. Wrong code: an agent path that writes `job.json` of a non-pending job. Enforced in `edit_job` (`hub/src/api.rs`).
- **An approval binds to the spec the owner reviewed.** `approve` carries `specHash` and change approve carries `changeHash`, both checked under `hub.jobs` (409 `changed` on a mismatch); `enable` refuses a pending job. Wrong code: an approve without a hash. Enforced in `approve`, `enable` and `approve_change`.
- **The scheduler and runner read only `job.json`.** Wrong code: merging `change.json` into a run. Enforced in `hub/src/scheduler.rs` and `hub/src/runner.rs`.
- **Only an owner token approves or dismisses a change, and issues or revokes agent app tokens.** Enforced by the owner router in `router` (`hub/src/api.rs`).
- **Added by takes the app from the token only.** Session, entrypoint, folder, model and MCP client are claims, each length- and form-checked and dropped on a miss. Wrong code: a header or body field that sets `app`. Enforced in `origin` (`hub/src/api.rs`). Added by stays the first app; `changedBy` records the app of the last approved change or the owner edit.
- **The CLI and MCP forward only `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_ENTRYPOINT`, the cwd, MCP `clientInfo` and the `--by` claim.** Wrong code: forwarding an email, account, org or any other variable. Enforced in `Context::from_env` (`hub/src/client.rs`).
- **Only an owner token deletes notifications.** `POST /v1/history/delete` (`{"ids": [..]}`, 1 to 2000 history IDs, else 400 `invalid-ids`; returns `{"removed": n}`) sits on the owner router and rewrites `history.jsonl` under the append lock. A history line may carry `details` (at most 20000 characters), `level` (`error`, `success`, `warning` or `info`, else 400 `invalid-notification`; absent means info) and, on a failed job notice from lydrad, `run` (job, command, exit, run time and the last 40 output lines, each marked when it came from stderr). Wrong code: an agent-token delete route, or a client rewriting `history.jsonl`. Enforced in `router` and `Hub::delete_notes`.
- **Desktop banners are sent as the Lydra app** (`mac-notification-sys`, bundle id equal to `tauri.conf.json` `identifier`). macOS asks for notification permission for Lydra.
- **Webhook bodies omit Added by** (local paths and session ids stay on the hub). Enforced in `hub/src/channels.rs`.
- **`ensure` never rotates a token.** On an existing store it repairs only a missing or mismatched owner token; agent tokens are left alone, and revoking the legacy token never touches the owner token. Enforced in `auth::ensure`.
- **Known gap:** on one Mac every agent runs as the owner's user and can read every token file, `owner.token` included. App names and the approval gate hold against honest local agents only; remote clients get real separation.

## Where it lives

- `hub/src/`: store, history, channels, secrets, scheduler, runner, API and auth (`auth.rs`: tokens and `Origin`; `cli.rs`, `mcp.rs`, `client.rs`: token order and caller context).
- `src-tauri/src/hub_view.rs`: the window's only path to the hub, through `hub::client` (local socket, or pinned HTTPS with a stored token).
- `src-tauri/src/daemon.rs`, `src-tauri/src/adopt.rs`: Mac daemon install and adopted launchd labels.
- `src-tauri/src/claude/sessions.rs`, `src-tauri/src/system_ops.rs`: live sessions and their stop.
- ADR 0001 (amended 2026-12-19): network and platform rules.
