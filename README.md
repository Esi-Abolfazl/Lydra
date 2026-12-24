# Lydra · multi-account sync for Claude

Lydra is a tray app for macOS, Windows and Linux. It runs several Claude desktop accounts side by side. It keeps their sessions in sync. It shows the limits of each account.

## What it does

- Opens each account in its own Claude desktop window, side by side.
- Syncs sessions between the accounts of one sync group on a timer. A session you start in one account shows up in the others of its group. Sync is off for new accounts. Accounts shows one section per sync group, then "Not synced". Select an account and choose "Move to…" in its details to put it in a group, start a new one, or take it out of every group. A group's ··· button opens its options, where you can also rename it. Upgrades keep every account in the group "Main".
- Can also sync the saved environments of Claude's new-session menu in the same groups: adds, edits and deletes. This is off until you turn on "Sync environments" in a group's options (the ··· button next to its name in Accounts). Each group has its own switch, and turning it off leaves each account with what it has. Claude keeps these in its browser storage, so Lydra adds its change there and touches nothing else in it. If a Claude update changes that storage, Lydra stops writing and the sync log says why. A change reaches an account when its Claude window is closed; "Restart all Claude windows" does that for all of them. Only environments on this computer sync. Cloud, SSH and Remote Control environments stay in their account, and so do environment variables and the model and effort of each environment. Claude allows 200 environments per login: when an account is full, the rest wait until there is room.
- "Remove account…" keeps the account's folder on disk. For an account Lydra created, with its Claude window closed, you can also move that folder to the Trash. It is never deleted for good.
- Shows the 5-hour and weekly use of each account.
- Lets you give each account a color and a label.
- Lists each account's scheduled tasks (read only) and warns when one would run twice or never (on macOS in Needs You, on Windows and Linux above the account list).
- Collects notifications from your scripts and agents, and runs background jobs, on this Mac and on your other machines (macOS, see "Background hub").
- Lives in the tray. The icon fills up with the highest usage of your accounts. It turns orange as a warning and red when a limit is nearly full. A red dot means that the last sync failed.
- The menu bar shows the Needs You count next to the icon (macOS). The menu starts with up to 5 Needs You items and "Show N More…". Then it lists your accounts with their usage, "Open Lydra", "Settings…", the last sync, "Sync Now" (when a sync group has 2 or more accounts), "Restart All Claude Windows…" (macOS) and "Quit Lydra". Before macOS 14, macOS can slow a closed window, so the menu bar number can lag while the window is closed.

Sync is macOS only for now. Windows and Linux builds run with sync off until Claude's folders and launch behavior are confirmed there.

## Install

Prebuilt apps are on the [Releases page](https://github.com/Esi-Abolfazl/Lydra/releases). The builds are not code-signed.

### macOS

1. Download the `.dmg` for your Mac: Apple Silicon or Intel.
2. Drag Lydra to Applications.
3. Gatekeeper blocks the first launch of an unsigned app. Run this once:

```bash
xattr -cr /Applications/Lydra.app
```

### Windows

1. Download the `.exe` installer and run it.
2. SmartScreen may show "Windows protected your PC". Click "More info", then "Run anyway".

### Linux

Download the `.deb` and install it:

```bash
sudo apt install ./Lydra_*_Linux_x64.deb
```

## Use

- **Accounts**: the list shows each account with its status and its 5-hour and weekly use. The details beside it show the selected account: every limit, running sessions (macOS), scheduled tasks, sync group, label and color, and "Remove account…". The list starts on the "Use next" account. In a narrow window the details replace the list, and "‹ Accounts" returns.
- **Add account**: click the + button and give it a name. Then click Open and sign in to Claude there. Lydra asks for no sign-in of its own.
- **Open**: click Open on an account's row, or under its details, to open its Claude window.
- **Keyboard** (Ctrl replaces ⌘ on Windows and Linux): Up and Down move through the accounts, Right reaches Open, Return moves to the details and Escape goes back. ⌘N adds an account, ⌘O opens the selected one and ⌘R refreshes. ⌘N also adds a channel or a machine in those places, and Control-⌘-S shrinks the sidebar to its icons and back.
- **Panel sizes**: drag the line between a list and its details, or focus it and use the arrow keys. Double-click it for the normal width. Lydra keeps the width.
- **Restart all Claude windows**: tray menu item, or the ··· menu in Accounts. Use it after a Claude update. Lydra asks you first, in the window; the tray item opens the window to ask. It then asks each window to quit, syncs once and reopens the ones that were open. A window that does not quit stays open and you quit it yourself.
- **Scheduled tasks**: an account with tasks shows a "Scheduled tasks" line in its details. Lydra never changes or copies a task.
- **Sign in**: quit your other Claude windows first. The sign-in can open in another account.
- **Settings**: on macOS choose Settings in the sidebar or the title menu; on Windows and Linux click the gear button.
  - General: Show in Dock (macOS; off keeps Lydra in the menu bar only), Open at login (Lydra starts hidden in the menu bar, in the tray on Windows and Linux) and Log times (how job log stamps show, in this Mac's time zone: "20 Dec 10:15:04", "2026-12-20 10:15:04" or "10:15:04").
  - Menu bar and sync ("Tray and sync" on Windows and Linux): the icon ("Two dragons" shows the 5-hour limit in the tall dragon and the weekly limits in the short one; "App tile" and "Border" show the highest limit) and Sync every (how often accounts sync; it applies once 2 accounts share a sync group).
  - Updates: the version and "Install updates automatically".
  - On macOS, the "Agents and command line" row.

## Background hub (macOS)

The window has a sidebar with Accounts, Needs You, Notifications, Jobs, Sessions, Channels, Machines and Settings. The button left of the title (or Control-Command-S) shrinks the sidebar to its icons and back. Below 900px the sidebar becomes a menu in the title. `lydrad`, a background service, does the work, so notifications and jobs keep going when the window is closed.

- **Needs You**: what waits for you now, such as an approval, a failed job or a sign-in. Open an item to see its details and act there. An approval shows the command first, and environment values stay hidden until you click "Show values". A change shows Was and Now for what differs. If a request changes while it is open, approving and dismissing are off until you look at the new version. An action that failed stays with its item until the item changes or leaves. After five failed jobs, one "Show N more failed jobs" row holds the rest until you press it or the visit ends; the counts always include them.

- **Notifications**: what your scripts and agents sent, newest first, beside the details of the one you pick. Show all, unread or failed ones, filter by text or source, and pick one machine in the ⋯ menu. Click a notification to read it; with the arrow keys it counts as read after 1 second. The details show a failed run's output and command, where it was delivered, and one next step: "Show job", "Review" or "Show in Finder". "Mark all read" clears the unread count. "Delete read…" asks first, covers the notifications that were read when you opened it, and leaves machines that are offline alone. Command-Backspace deletes the selected or open one, one for each press. A notification deleted on another device leaves the list within 5 minutes.
- **Jobs**: commands that run on a schedule, in a list beside the details of the one you pick. The list groups them by state: needs approval, running, scheduled, disabled and launchd. A job an agent adds waits under "Needs approval" until you click "Approve and enable". The details hold today's runs, the output, the command, the settings and the job's channels, with "Run now", "Stop" or "Enable" pinned under them. A failed run shows its own output first. Each job keeps its runs from the last 24 hours (`run.recent` in the jobs API: start time, exit and whether you ran it by hand). "Disable" stops the schedule and "Enable" starts it again. "Edit" changes a job at once. With several machines, the ⋯ menu picks one, shared with Notifications.
  - When an agent changes a job you already approved, the job shows "Change waiting" with what would change. The approved version keeps running until you click "Approve change" or "Dismiss".
  - "Added by" names the agent app from its token. The model, folder, session and client are what the agent reported; Lydra cannot check them. While a job or a change waits for you they show with it; on an approved job they fold behind "Show what the agent reported".
  - Jobs also show "Last changed by" after an approved change or your edit. Revoking an app keeps its jobs.
- **Sessions**: the Claude Code sessions running on this Mac. Each shows its account and folder; click the account to open it in Accounts. Stop asks in the row first, then sends the session a stop signal. The row shows "Stopping…" until the session ends; after 30 seconds it says the session still runs, and you can stop it again.
- **Channels**: where notifications go (desktop, Telegram, webhook), as two lists beside details, grouped by machine. **Channels** shows each channel's last delivery. A failure shows at the top of its details, with the fix for that kind of channel pinned under them; "Send test" sits there when all is well. Each channel sends every source or only the sources you turn on, at a level you pick. The details also hold recent deliveries, the turned-off or turned-on sources, the address or chat ID and token, and "Remove channel…". **Sources** lists every source, the ones that differ from the defaults first, with one switch per channel that saves at once. A job's own channels are also in its details under Jobs. A failed save or test that you have moved away from shows in a line at the bottom of the window until you dismiss it or the same save works. Tokens are stored on the machine and never shown again. A `lydrad` older than this app does not refuse to overwrite a channel added elsewhere, so update your machines. Webhooks do not carry Added by.
- **Machines**: this Mac and the machines you added (a home server that runs `lydrad` in Docker), beside the details of the one you pick. A machine with a problem says it at the top: offline, the token was rejected, the certificate changed or another version. The details show the address, fingerprint, token kind and versions, links to its jobs, notifications and channels, and "Remove machine…". "+" adds a machine in two steps and checks its certificate fingerprint for you; "Add again…" starts with the name and address filled in. A sleeping machine does not hold up the others.
- **Settings** is one page, and each control saves at once. "Agents and command line" installs the `lydra` command, lists the agent apps and copies the setup of each. Each app has its own token; "Revoke…" cuts off only that app.
- **launchd jobs**: "Choose launchd jobs…" in the ⋯ menu of Jobs picks existing ones to show there. Lydra can start and stop them. It never edits, loads or removes them.

The first launch installs lydrad as a login item. After an update Lydra registers it again, which can take a minute; the window says "Starting the background hub" until it is back. If you turn it off in System Settings, Login Items, Lydra leaves it off and says so.

## Use with agents

The `lydra` command sends notifications and adds background jobs. Agents call it, or its MCP server.

Install it from the Lydra window: Settings, "Agents and command line", "Install command line tool". The action links `~/.local/bin/lydra` to the tool inside the app.

Connect an agent app: Settings, "Agents and command line", "Add app…", then "Copy setup" on its row. Lydra creates the app's token and copies its MCP command, for example:

```bash
claude mcp add --scope user lydra -- ~/.local/bin/lydra mcp --app claude-cli
codex mcp add lydra -- ~/.local/bin/lydra mcp --app codex
```

The Claude app and the Claude CLI share one MCP entry, so the last one you add wins.

The copied text ends with lines for the agent's `AGENTS.md`:

- Send notifications with `lydra --app <app> --by <model> notify --source <project>.<what> TITLE MESSAGE`.
- Add jobs with `lydra --app <app> job add ...` and change them with `lydra --app <app> job edit ...`. They wait until the owner approves them in the Lydra window.
- Make every scheduled or repeating task a Lydra job whenever possible. Lydra shows launchd and cron tasks read only.
- Use launchd, cron or a login item only when a Lydra job cannot do the task (it needs root or must run before login), and say why.
- When the agent changes a launchd or cron task, it offers to move it into Lydra, and asks before it unloads the old one.
- Never read Lydra's token files.

Without `--app`, `lydra` uses `LYDRA_APP`, then the Claude app's token when it runs inside the Claude app, then the legacy agent token (`agent.token`). Scripts set up before 0.3.0 keep working on the legacy token until you revoke it.

Commands:

```text
lydra [--host H | --app APP] [--by MODEL] notify | job add|edit|list|run|stop|log|remove | status | host add|list|remove | token show | mcp
```

- `notify [--source S] [--open PATH] [--details TEXT] [--level L] [--] TITLE [MESSAGE]` sends a notification. `--details` is the longer text (up to 20000 characters) the owner sees when they open it. `--level` is `error`, `success`, `warning` or `info` (default). `error`, `success` and `warning` get an icon and a label, `info` has none. The MCP `notify` tool takes the same `details` and `level` fields.
  Inside a Lydra job, `lydra notify --source <project>.<what> -- TITLE MESSAGE` works with no `--app`. Lydra gives each run its own token, and the notification shows as the job. The token works only for `notify` and ends with the run. Inside a job, `notify` uses the run token and other commands keep their usual token. After `--`, TITLE may start with `-`.
- In the Lydra window the owner can open a notification, mark one read, delete one, and clear all read ones. Deleting calls `POST /v1/history/delete` (owner token only).
- Desktop banners show as Lydra. Allow notifications for Lydra in System Settings, Notifications.
- `job add --name N (--every 30m | --at HH:MM) ... -- CMD` adds a job. The owner approves it before it runs.
- `job edit N [--every ... | --at ...] [--cwd DIR] [--env K=V] [--unset-env K] [--timeout SECS] [-- CMD]` changes a job. On an approved job the change waits for the owner; the approved version keeps running.
- `--app APP` uses that agent app's token on this Mac. `--by MODEL` (or `LYDRA_MODEL`) names the model you run as; the owner sees it as a claim.
- `token show [--app APP]` prints the legacy agent token, or that app's, for `host add` on another machine.
- `host add NAME URL` saves another machine. It asks for the token (or reads it from stdin). Compare its fingerprint with `lydra token show --fingerprint` on that machine.
- `--host H` runs a command on a saved machine.
- `lydra status` shows the hub status. The accounts table stays in `lydra-status`.

## Run on a NAS or server

`lydrad` runs in Docker. It serves the HTTPS API on port 7878 and keeps its store in `/data`. The image sets `LYDRA_REMOTE=1`, which turns HTTPS on at the first start only; later starts use the saved `config.json`.

Start it with the compose file. Copy `docker/compose.yml` to the NAS, or run this in a clone:

```bash
docker compose -f docker/compose.yml up -d
```

Settings, all optional:

- `PUID` and `PGID` are the NAS user and group that own the data folder. The default is 1000.
- `TZ` sets the time zone for schedules. The default is `UTC`.
- `LYDRA_HOSTNAME` is the machine name in notifications. The default is `lydrad`.
- `./data` holds the store. Back it up like any other data folder.

Mount folders for jobs as read-only bind mounts, for example `- /volume1/scripts:/scripts:ro`. A job path is a path inside the container, so it starts with `/scripts`.

The image is small. To add tools, build a derived image. The image runs as root and the entrypoint drops to `PUID`, so the derived image needs no `USER` line:

```dockerfile
FROM ghcr.io/esi-abolfazl/lydrad:latest
RUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*
```

Connect your Mac to the NAS:

```bash
docker exec lydrad lydra token show
docker exec lydrad lydra token show --fingerprint
```

In the Lydra window, open Machines and click "+". Paste the token, then the fingerprint; Lydra compares it for you. To approve the NAS's jobs from the window, paste its owner token instead of the agent token:

```bash
docker exec lydrad cat /data/owner.token
```

From the command line, add the host with the fingerprint from those commands. It asks for the token; paste it there. Then send to it:

```bash
lydra host add nas https://<nas-ip>:7878 --fingerprint <fingerprint>
lydra --host nas notify --source test.nas Hello
```

The machine needs no channels and no Lydra app. Your Mac collects its notifications and sends them through your Mac's channels, also the ones from while your Mac slept. Open a job in the Lydra window to choose its channels. Channels you add on the machine itself send too.

Never forward port 7878 from the internet. Use your LAN or a VPN. Lydra connects to other machines directly, never through a proxy.

## No tokens, ever

Lydra never reads, copies, stores or sends Claude tokens or cookies.

- It reads Claude's local files only.
- It asks for no Claude sign-in.
- Its only network calls go to the update check, the channels you set up (Telegram, webhooks) and your own hosts (another lydrad).

## Status for scripts

`lydra-status` prints each account's limits without opening the app. It only reads files and writes nothing.

```bash
cargo run --manifest-path src-tauri/Cargo.toml --bin lydra-status
cargo run --manifest-path src-tauri/Cargo.toml --bin lydra-status -- --json
```

- No flag: one line per account with label, plan, 5-hour %, 7-day %, 7-day reset and "use next".
- `--json`: the same status the window gets: `{"accounts": [...], "taskWarnings": [...]}`.
- Exit code 0. Exit code 1 with a message on stderr when the accounts file is missing or invalid. Exit code 2 for an unknown option.
- The macOS app bundle includes it: `Lydra.app/Contents/MacOS/lydra-status`. Other systems are not checked yet.

## usage-band (optional)

Lydra works alone. The usage-band mod for Claude desktop is an optional companion. With it, Lydra adds:

- Reset times for each limit.
- A per-model split of the weekly limit.
- A shared frame: the color and label you set in Lydra also frame usage-band's band in that account's Claude window.

Without usage-band, Lydra shows percentages from Claude's own usage history, with no reset times.

## Updates

Lydra checks for updates when it starts and every 6 hours after, even with "Install updates automatically" off. Settings shows the version and a "Check for updates" button. When a release exists, Settings shows "Install and restart".

With "Install updates automatically" on, a new version downloads in the background. On macOS and Linux it installs at once and runs from the next launch. On Windows the installer closes the app, so the update installs when you quit. With it off, nothing downloads until you choose "Install and restart". A "Restart to update" button appears when an update is ready. A form you change while it installs keeps Lydra open: press the button when you are done.

## Develop

```bash
pnpm install                # frontend deps
pnpm tauri dev              # run the app (dev)
pnpm test                   # type check, UI tests, Rust tests
```

## License

MIT. See `LICENSE` and `NOTICE`.
