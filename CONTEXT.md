# Lydra

Tray app that runs several Claude desktop accounts and keeps their sessions in sync. This glossary fixes the canonical domain terms.

## Language

**Read watermark**:
The per-machine id of the newest notification the owner has read. Notifications after it count as unread.
_Avoid_: last seen, cursor

**Account**:
One Claude desktop sign-in that Lydra manages. It has an id, a name and a data dir. Its uuid comes from `lastKnownAccountUuid` in `<dataDir>/config.json`.
_Avoid_: profile, user

**Sync group**:
A name on an account (`group` in `accounts.json`). Accounts with the same group, ignoring case, sync only with each other. An account with no group never syncs. A group of one account does nothing.
_Avoid_: team, folder, set

**Root**:
The folder tree of one account inside its data dir: `claude-code-sessions/<acct>/<org>/`. Sync reads and writes records in roots.
_Avoid_: workspace, folder (bare)

**Record**:
One session file, `local_<uuid>.json`, in a root. A `deleted_<uuid>` marker means the session was deleted.
_Avoid_: session file, entry

**Scratch area**:
The folder `scratch-workspaces/<acct>/<org>/` that holds a session's working files. Sync shares it between accounts with links.
_Avoid_: temp folder, sandbox

**Frame**:
The color and label file `frames/<uuid>.json` that Lydra Band draws around an account's window. Lydra reads and writes it.
_Avoid_: border, theme

**Limits**:
The usage rows of an account (5-hour and weekly use, reset times) from Lydra Band's `limits/<uuid>.json`. Without Lydra Band, Lydra reads `plan-usage-history.json`.
_Avoid_: quota, usage (bare)

## Background hub

**Notification**:
One message a script or agent hands to Lydra: a source, a title, a message and an optional path to open.
_Avoid_: alert, event, notice

**Source**:
The dotted id of the script, job or agent that sent a notification, such as `resume.job-scan`. Exceptions are stored under its rule key.
_Avoid_: app, sender name, origin

**History**:
The append-only file of every notification Lydra handled, with the delivery result per channel.
_Avoid_: log, inbox, feed

**Channel**:
One named place a notification can go: the desktop, a Telegram chat or a webhook. The user configures it once. It has a default (every source, or only sources turned on) and a level.
_Avoid_: backend, provider, target

**Source exception**:
A source's `on` or `off` for one channel, against that channel's default. Setting one equal to the default removes it. A default change keeps a stored one that now equals the default: it is inactive and ignored until the default changes back.
_Avoid_: route, rule, subscription, filter

**Rule key**:
The key exceptions are stored under: `job.<name>` for a job's notices, else the declared source.
_Avoid_: route key, source id

**lydrad**:
The headless daemon on one machine that records notifications, delivers them and runs jobs. It is the only writer of the hub store. On your computer it starts at login; on a NAS or server it runs in Docker.
_Avoid_: server, service, backend, agent

**Host**:
One machine that runs lydrad, as a client sees it: a name, a URL and a pinned certificate fingerprint.
_Avoid_: node, server, remote, device

**Job**:
A command lydrad runs on a schedule as its child, so a failed run becomes a notification.
_Avoid_: task (bare), cron, agent

**Pending job**:
A job added through the CLI, MCP or a remote client that does not run until the owner approves it in the window.
_Avoid_: draft, queued job, proposed job

**Adopted job**:
A launchd label the Mac viewer lists and controls read-only. Lydra never writes, loads or removes its plist.
_Avoid_: external job, watched job

**Built-in tool**:
Lydra Band or Retro: a tool Lydra downloads, installs and keeps up to date, apart from the app's own version.
_Avoid_: plugin (for the product), add-on, extension

**Agent token**:
A token one agent app uses, named for that app. It can notify, read, add pending jobs and propose changes, but cannot approve, enable or configure. The owner issues and revokes each one.
_Avoid_: API key, client token

**Agent app**:
The program an agent runs in (Claude app, Claude CLI, Codex, Gemini CLI, Cursor, OpenCode), known from the agent token it presents.
_Avoid_: client, agent (for the program), integration

**Pending change**:
An edit an agent asks for on an approved job. The approved version keeps running until the owner approves or dismisses the change.
_Avoid_: proposal (bare), draft, edit request

**Added by**:
Who created a job, notification or pending change: the agent app from its token, plus the session, folder and model the caller reports. The reported parts are claims.
_Avoid_: author, owner (for agents), creator

**Owner token**:
The token only the Lydra window holds. It approves and enables jobs and changes channels, source exceptions and remote access.
_Avoid_: admin token, master key

**Live session**:
A running Claude Code session process, with its child processes, under one account.
_Avoid_: agent, worker, chat
