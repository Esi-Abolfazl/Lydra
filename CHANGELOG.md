# Changelog

All notable changes to Lydra are documented here.

Format: one `## [version]` heading per release. The lines under it, until the next heading, are that release's notes.

## [0.10.0]

## What's new

- You can remove any account from Lydra, also the one you open without Lydra. Its Claude folder stays on disk, so you can add it back later.
- You can choose the order of your accounts: open the ⋯ menu on Accounts and click Edit order. Drag an account, or move it with the keyboard, then click Done. The tray uses the same order, and each account keeps its color.

## Fixes

- An account that you signed out of no longer shows "Same login as" another account. It asks you to sign in.
- A signed-out account no longer pauses the sync of its group.

## Upgrade notes

- After you remove an account that synced with others, quit all Claude windows once while Lydra runs. Then each account gets its own copy of the files they shared.

## [0.9.0]

## What's new

- Retro's daily, weekly and monthly reviews and the project checkup are now separate. Each has its own page with a switch, a time, limits, Run now and its past runs. Your daily review keeps its time.
- The project checkup is off until you turn it on. Once a week, Claude reads the code of the project you worked in most and suggests up to 3 cleanups. It changes nothing.
- Retro and Jobs use color and icons, so you can see at a glance what is on, what failed and which proposals matter most.
- Saved proposals have their own tab, and an answered proposal shows what was really changed.
- You can dismiss a failed review in Needs You. It comes back when the review fails in another way, or works and then fails again.
- A job can run on days of the month, such as the 1st and the 15th: `--at 09:00 --month-days 1,15` with `lydra job add`.
- You can run a disabled job once. It stays disabled.
- The logo in the sidebar has its own color, so it no longer looks like a button.

## Fixes

- A job that you stop no longer counts as failed.

## Upgrade notes

- Update `lydrad` on your other machines too. An older one can't run a job on days of the month.
- The separate reviews need Retro 1.3.0. Lydra gets it by itself after this update.

## [0.8.0]

## What's new

- Lydra now comes with two tools, Lydra Band and Retro, on macOS and Linux. The first time you open this version, it asks which ones you want. Nothing is downloaded before you answer.
- Lydra Band puts your limits, the session's cost and your last test run above the message box in Claude Code. If you already have it, Lydra keeps the copy you have.
- Retro looks back at your sessions once a day and suggests changes to your rules, skills and notes. It has its own page, where you answer each proposal, see past reviews, set limits and choose the models. Claude reviews only Claude sessions, and ChatGPT only ChatGPT sessions.
- Both tools update by themselves. Settings shows their versions.
- An agent can set up Lydra for you. It sends one request, and nothing changes until you approve it in Needs You.
- You can dismiss a failed job in Needs You. It comes back when the job fails in another way, or works and then fails again.
- Linux: Lydra opens your Claude accounts, each in its own window.
- Linux: jobs, notifications, channels, Needs You and machines work, and so does the `lydra` command. They run in the background as a systemd service for your user, and Lydra turns it on the first time you open it.
- Windows: jobs, notifications, channels, Needs You and machines work, and so does the `lydra` command. They run in the background from your login on, and Lydra turns them on the first time you open it.
- When a sign-in lands in the wrong Claude window, two accounts end up with the same login. Lydra now marks both in red, and a sync group with two such accounts pauses until each has its own login again. Until then, both show their Lydra name and not their label.
- The shrunken sidebar has a new look: the Lydra logo on top, larger icons and one clear badge style.
- The selected account keeps its small usage meters.
- Press Command and + to make everything in Lydra larger, up to 200%, and Command and 0 for the normal size. On Windows and Linux, use Ctrl. Lydra keeps the size.
- Needs You says when it could not read something, and offers Try again.

## Upgrade notes

- The first sync after the update starts its history again. If you changed the same session in two accounts just before it, the newer one wins. Lydra keeps a backup of the other.
- If you start `lydrad` yourself on Linux, outside Docker, it now keeps its data in `~/.local/share/io.github.esi-abolfazl.lydra/hub`, not in `/data`. Set `LYDRA_HOME=/data` to keep the old folder. The Docker image doesn't change.

## [0.7.0]

## What's new

- The whole window is new. A sidebar lists the places: Accounts, Needs You, Notifications, Jobs, Sessions, Channels and Machines, with Settings below. You pick an item in a list and its details open beside it. In a narrow window the details replace the list.
- You can drag the line between a list and its details to give either side more room. Double-click it for the normal width.
- The sidebar can shrink to its icons. Click the button left of the title or press Control-⌘-S.
- Needs You collects what waits for you: approvals, failed jobs, broken channels and sign-ins. Open an item to see its details and act there.
- An approval shows the whole command, folder and schedule. When an agent changes a job, you see what it was and what it is now. If the request changes while you read it, Approve turns off until you look at the new version.
- The menu bar icon is the Lydra logo and fills with your usage: the tall dragon is the 5-hour limit, the short one the weekly limits. Settings has two more styles, an app tile and a border.
- The number in the menu bar now counts what needs you, not unread notifications. The menu lists up to 5 of those items first, then your accounts with their usage.
- Notifications can be filtered by state, machine or text.
- "Restart all Claude windows" asks first and says how many windows it closes.
- launchd jobs are picked in a sheet under Jobs.

## Fixes

- Saving an edit to a job no longer changes its command when an argument has a line break, is empty or ends with a space.
- Turning a job off or on no longer makes a waiting change impossible to approve.
- Adding a channel no longer overwrites one with the same name that was added in another window.
- A machine that is asleep no longer empties the lists of the others.
- An update no longer restarts Lydra while you have a changed form open.

## Upgrade notes

- Update `lydrad` on your other machines too. An older one does not have the channel and approval fixes.
- "Turn off" on a job is now called "Disable".

## [0.6.0]

## What's new

- Accounts in a sync group can share the saved environments of Claude's new-session menu. It is off until you turn on "Sync environments" for a group. An account gets changes when its Claude window is closed.
- Each sync group on the Accounts tab has a ··· button with its options: "Sync environments" and the group's name, which you can now change.

## Fixes

- After an update, the window no longer says that the background hub is not installed while Lydra restarts it.
- A launchd job whose file is gone can be unticked in Settings, and no longer blocks changes to the other jobs.

## Good to know

- Only environments on this computer sync. Environment variables never sync, and each account keeps its own model and effort for an environment.
- This is a new build of 0.6.0. In the first one, "Sync environments" had no effect. If you installed 0.6.0 on 22 December, download it again: Lydra does not update to the same version.
- If you delete all of an account's environments (2 or more) between two syncs, Lydra takes it for a reset and brings them back.

## [0.5.2]

## Fixes

- Lydra connects to your other machines directly. A system proxy no longer blocks them.

## [0.5.1]

## What's new

- Notifications from your other machines go through this Mac's channels. A machine that only runs jobs needs no channel of its own.
- An open job of another machine shows this Mac's channels, and you can turn each one on or off for that job.
- `LYDRA_HOSTNAME` in the Docker compose file sets the machine name in notifications.
- Session sync skips sessions that did not change, so it uses far less CPU.
- The app download is about half the size.
- Lydra keeps the newest 10 backups of each session per account, for up to 30 days.

## Fixes

- The approval note of a job on another machine says that it runs there, not on this Mac.
- A notification you delete during a refresh no longer comes back.
- Sync checks for open Claude windows again right before it changes a session.
- A power cut during a sync no longer leaves a partial session file.
- The notification history stays under 1 MB, even with long notifications.

## Upgrade notes

- If a machine and this Mac both have a channel to the same chat, you get its notifications twice. Remove one of the two channels.
- The first sync permanently deletes session backups beyond the newest 10 per session and account.

## [0.5.0]

## What's new

- Open a channel to see its settings, its recent deliveries and a Send test button.
- Each channel has a default. "Every source" sends from every job and script, new ones included. "Only sources I turn on" sends only from the ones you add.
- Each channel has a level: Everything, Warnings and errors, or Errors only.
- Turn a channel off for one job, or on for one job, from the channel page, the job's Notifications block or the new Sources page. Only these exceptions are listed, so a job page stays short however many channels you have.
- An opened notification shows where it was delivered and why, with a link to change where its source goes.
- Jobs notify as themselves: `lydra notify` inside a Lydra job needs no `--app`, and the notice follows that job's channel settings.
- `lydra notify` accepts `--` before the title.

## Upgrade notes

- Your "Every notification goes to" list moves to the new model on the first start. Channels in it get "Every source". Others get "Only sources I turn on".

## [0.4.4]

## What's new

- New app icon: two dragons on a saffron tile.

## [0.4.3]

## What's new

- Notifications show a status icon and a colored edge: red for errors, green for success, amber for warnings.
- A failed job's notification shows the exit code, run time, command and output in boxes, with error lines in red.
- `lydra notify --level error|success|warning|info` sets that status.

## [0.4.2]

## What's new

- A failed job's notification shows the command, how long it ran and the end of its output when you open it.
- Agents are asked to put what happened, the cause and your next step in every notification's details.

## Fixes

- lydrad comes back on its own after an update. Before, an update could leave it stopped ("lydrad is not running") until you removed it by hand. The first launch after an update can take about 30 seconds to bring it back.
- An opened notification shows its Mark read and Delete buttons without hovering, and channel names start with a capital letter.
- Job strips show earlier runs today in gray when Lydra has no record of how they ended, for example runs from before lydrad kept a run list.

## [0.4.1]

## What's new

- The Accounts tab shows one section per sync group, then "Not synced". Each header says how many accounts share sessions.
- Open an account and use "Move to" to put it in a group, take it out of every group, or start a new group. Moving into a group that has other accounts asks first.
- "Remove from Lydra" can also move the account's folder to the Trash, for an account Lydra created. Its Claude window must be closed. The default account, and accounts you pointed at your own folder, never offer it.

## Fixes

- Clicking the menu bar icon now brings Lydra to the front instead of hiding it. Close the window to hide it.
- Questions and errors no longer use the warning color. Errors are red.
- The label editor's field grows to the row width, and its buttons sit under it.
- A long account name wraps to two lines instead of ending in "...". The meters column appears only when an account has meters.
- "Scheduled tasks" shows an arrow, so it looks like something you can open.
- The footer says "No accounts sync" when no group has 2 accounts, and a failed Sync now shows its error there.
- Focus returns to "Remove from Lydra" when you keep the account, and to Keep when the confirm opens.
- The account chip uses the first letter of the name shown on the row, emoji included.
- The account letter and the new-sessions count use dark text on a light account color, so you can read them.

## [0.4.0]

## What's new

- Open a notification to see all of it: the full message, the details the sender added, who sent it, where it was delivered and its path.
- Mark one notification read or delete it with the buttons that show when you hover its row. "Delete read" clears every read one.
- Scripts and agents can add longer details to a notification: `lydra notify --details`, or `details` in the MCP tool and the API.
- Desktop banners now come from Lydra, with its name and icon, instead of Script Editor. Allow notifications for Lydra in System Settings if macOS asks.
- Job rows show the last result as a colored dot, the next run on the right and a shorter schedule.
- An opened job shows its last run with the next run beside it, and a strip of today's runs: green for ok, red for failed, dots for runs you started by hand.
- Job logs show times in your Mac's time zone. Settings, "Log times" picks the format.
- Sessions sync inside sync groups. Pick a group in an account's details. Accounts in one group share sessions with each other, and an account with no group never syncs, so you can add accounts just to see their limits.
- Agents set up from Lydra now add scheduled tasks as Lydra jobs. They use launchd or cron only when a job cannot do the task, and say why.

## Upgrade notes

- If you used Lydra before, every account is in the sync group "Main", so sync works as before. Change it in an account's details.
- The day strip starts empty and fills in as jobs run after the update.
- Deleting notifications on another machine needs Lydra 0.4.0 there too.

## [0.3.0]

## What's new

- Agents can now change a job. On a job you already approved, the change waits under "Change waiting" with what would change, and the approved version keeps running until you approve or dismiss it. Approving checks that the job is still the one you reviewed.
- "Edit" changes a job from the Jobs tab. Your edit applies at once.
- Each agent app gets its own token: Claude app, Claude CLI, Codex, Cursor, OpenCode or a name you pick. Settings, "Command line and agents" lists them. Revoke one to cut off only that app.
- Jobs, changes and notifications show "Added by" the app, with the model, folder and session the agent reported.
- Jobs show "Last changed by". Revoking an app keeps the jobs it added, and another agent can change them with your approval.
- New commands: `lydra job edit`, `--app` and `--by`. The MCP server gets `job_edit`.
- On its first start the background hub posts "Background hub is on" to Notifications, so you can see the install worked.
- Fixed: after an update the background hub could stay stopped, because macOS lost track of the replaced app. Lydra now registers the hub again after each update or reinstall, and when it does not start.

## Upgrade notes

- Existing tokens keep working. Scripts and remote machines set up with `agent.token` now show as "Agent (legacy)". Revoke it only after you set them up again with an app.

## [0.2.1]

## Fixes

- The background hub now starts on macOS. Lydra 0.2.0 shipped without a sealed app signature, so macOS refused to start lydrad and Jobs said it could not find it.

## [0.2.0]

## What's new

- Lydra is now a hub for your scripts and agents. A background service, lydrad, keeps their notifications, sends them to your desktop, Telegram or a webhook, and runs jobs on a schedule. It keeps working when the window is closed.
- New tabs: Notifications, Jobs and Sessions. The menu bar shows how many notifications you have not read.
- A job an agent adds waits under "Needs approval" until you approve it. Agents cannot approve their own jobs.
- Sessions lists the Claude Code sessions running on this Mac. You can stop one; Lydra asks first.
- Settings has new pages: Machines, Channels, Command line and agents, and launchd jobs.
- Add a NAS or another machine that runs lydrad in Docker. Lydra compares its certificate fingerprint for you.
- Install the `lydra` command from Settings to send notifications from scripts. Copy the agent setup to connect Claude Code, Codex or Cursor.
- Pick existing launchd jobs to show under Jobs. Lydra can start and stop them. It never changes them.
- The Docker image is `ghcr.io/esi-abolfazl/lydrad`.
- The hub runs on macOS. The Windows and Linux builds keep the accounts window only.

## [0.1.6]

## What's new

- "Edit label and color" and "Remove from Lydra" now look like buttons. Remove is red and sits on its own at the right.
- An account's status line wraps to a second line instead of cutting off, so you always see the full reset time.

## [0.1.5]

## What's new

- The accounts window is now one list. Each account is a compact row with its 5-hour and weekly bars and an Open button. Click a row to see its full limits, scheduled tasks and the edit options.
- An account's problem (sign-in needed, a limit used up or nearly used up) shows on that account's row. The box at the top keeps only scheduled-task warnings.
- Open no longer asks for macOS Automation permission, also after a Lydra update.
- macOS names the app "Lydra" in its background-activity notice. "Open at login" keeps working after the rename.
- Fable's share of the weekly bar is a deeper purple, so it stands out on every bar color.
- Settings opens from a gear button at the top right. Add account is the + beside it.

## [0.1.4]

## What's new

- Fixes updates on Intel Macs, Windows and Linux. Version 0.1.3 reached only Apple Silicon Macs.

## [0.1.3]

## What's new

- Settings now shows your Lydra version and a "Check for updates" button. When a new version is out, click "Install & restart".
- Lydra checks for updates even with "Install updates automatically" off. With it off, nothing downloads until you choose to install.

## [0.1.2]

## What's new

- Fixed: a chat cut off when Claude quit could resume in two accounts at once. Sync now keeps Claude's resume mark in the account that set it.
- A "Use next" badge marks the account with the most room left in its 5-hour and weekly limits.
- Each account card lists its scheduled tasks. Lydra warns when one task is on in two accounts (it would run twice) or sits in an old account folder.
- "Restart all Claude windows" in the tray and in Settings (macOS). It quits every open Claude window, syncs once, then opens the same windows again. Use it after a Claude update.
- The account card shows a note when you sign in while other Claude windows are open.
- `lydra-status` ships inside the app. It prints each account's limits and task warnings; add `--json` for scripts.

## [0.1.1]

## What's new

- No changes you will see. This release checks that automatic updates work end to end.
- Corrected the 0.1.0 notes: reset times and the shared frame need usage-band, and sync copies new sessions into an open window but never overwrites one.

## [0.1.0]

## What's new

- Run several Claude desktop accounts side by side. Add an account, open it, and each one keeps its own window.
- Sessions sync between accounts on a timer you set in Settings (macOS only for now). Sync never overwrites a session while its Claude window is open.
- See the limits of each account: 5-hour and weekly use. With usage-band, Lydra also shows reset times and the per-model split; without it, Lydra reads Claude's own usage history.
- Give each account a color and a label. With usage-band, the same frame appears around usage-band's band in that account's window.
- Tray menu with your accounts, a sync-now item and quit.
- Settings: show in Dock (macOS), open at login, install updates automatically, sync interval.
- Automatic updates. On Windows an update installs when you quit.
- Lydra reads local files only. It never reads or sends Claude tokens. The update check is its only network call.

## More info

- Project skeleton: Tauri 2, React, Vite, pnpm, CI matrix.
- Release workflow for macOS (Apple Silicon and Intel), Windows and Linux.
