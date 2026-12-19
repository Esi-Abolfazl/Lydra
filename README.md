# Lydra · multi-account sync for Claude

Lydra is a tray app for macOS, Windows and Linux. It runs several Claude desktop accounts side by side. It keeps their sessions in sync. It shows the limits of each account.

## What it does

- Opens each account in its own Claude desktop window, side by side.
- Syncs sessions between your accounts on a timer. A session you start in one account shows up in the others.
- Shows the 5-hour and weekly use of each account.
- Lets you give each account a color and a label.
- Lists each account's scheduled tasks (read only) and warns when one would run twice or never.
- Lives in the tray. The menu lists your accounts, a "Sync now" item, "Restart all Claude windows" (macOS) and "Quit".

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

- **Add account**: click the + button and give it a name. Then click Open on its row and sign in to Claude there. Lydra asks for no sign-in of its own.
- **Open**: click Open on an account's row to open its Claude window. Click the rest of the row to show its limits, tasks and edit options.
- **Restart all Claude windows**: tray menu item or button in Settings. Use it after a Claude update. Lydra asks each window to quit, syncs once and reopens the ones that were open. A window that does not quit stays open and you quit it yourself.
- **Scheduled tasks**: an account with tasks shows a "Scheduled tasks (N)" line in its details. Lydra never changes or copies a task.
- **Sign in**: quit your other Claude windows first. The sign-in can open in another account.
- **Settings**: click the gear button in the window.
  - Show in Dock (macOS): off keeps Lydra in the menu bar only.
  - Open at login: Lydra starts hidden in the tray.
  - Install updates automatically.
  - Sync every: how often sessions sync.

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

Lydra checks for updates when it starts and every 6 hours after, even with "Install updates automatically" off. Settings shows the version and a "Check for updates" button. When a release exists, Settings shows "Install & restart".

With "Install updates automatically" on, a new version downloads in the background. On macOS and Linux it installs at once and runs from the next launch. On Windows the installer closes the app, so the update installs when you quit. With it off, nothing downloads until you choose "Install & restart". A "Restart to update" button appears when an update is ready.

## Develop

```bash
pnpm install                # frontend deps
pnpm tauri dev              # run the app (dev)
pnpm test                   # type check, UI tests, Rust tests
```

## License

MIT. See `LICENSE` and `NOTICE`.
