// Updater wiring, as Qanary `update.ts` (pinned handle, installed-handle memory). Settings decides whether the
// automatic round runs. tauri.conf.json holds a placeholder key and endpoint until task 4.1, so a check fails and is
// logged to the backend log, never thrown.
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";

export interface UpdateInfo {
  version: string;
}

export interface Hooks {
  /** A new version is downloaded (macOS and Linux: installed too) and waits for a restart. */
  onReady: (version: string) => void;
  log: (message: string) => void;
}

let pending: Update | null = null;
// Set once a download starts. From then on `pending` is the handle on disk, and a newer release found later waits
// for the next launch.
let committed = false;
// The handle whose install already ran: a restart only has to relaunch.
let installed: Update | null = null;

/** Tests only. */
export function resetUpdateState(): void {
  pending = null;
  committed = false;
  installed = null;
}

/** The newest release if any. The pinned handle changes only before a download starts. */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  try {
    const update = await check();
    if (!update) return null;
    if (!committed && pending?.version !== update.version) pending = update;
    return { version: update.version };
  } catch (e) {
    if (String(e).toLowerCase().includes("up to date")) return null;
    throw e;
  }
}

async function install(): Promise<void> {
  if (!pending) throw new Error("no update downloaded");
  if (installed === pending) return;
  await pending.install();
  installed = pending;
}

/**
 * One automatic round. A downloaded update is not fetched again: it waits for a restart.
 * macOS and Linux install at once (the app keeps running; the new version starts at the next launch).
 * Windows only downloads: its installer closes the app, so install runs on Quit or on "Restart to update".
 */
export async function autoUpdateOnce(os: string, hooks: Hooks): Promise<void> {
  if (committed) return;
  try {
    const info = await checkForUpdate();
    if (!info || !pending) return;
    committed = true;
    try {
      await pending.download();
    } catch (e) {
      committed = false; // nothing usable on disk: a later round may try again
      throw e;
    }
    if (os !== "windows") await install();
    hooks.onReady(pending.version);
  } catch (e) {
    hooks.log(`update check failed: ${e}`);
  }
}

/** Installs the downloaded update (unless already installed) and relaunches. */
export async function restartToUpdate(): Promise<void> {
  if (!committed || !pending) throw new Error("no update downloaded");
  await install();
  await relaunch();
}

/** Quit: install a downloaded update first (Windows), then quit whatever the install did. */
export async function installBeforeQuit(quit: () => unknown, log: (m: string) => void): Promise<void> {
  if (committed && pending) {
    try {
      await install();
    } catch (e) {
      log(`install on quit failed: ${e}`);
    }
  }
  await quit();
}
