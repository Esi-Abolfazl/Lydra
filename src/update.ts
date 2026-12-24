// Updater wiring, as Qanary `update.ts` (pinned handle, installed-handle memory). App decides when to check,
// download and install.
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";

export interface UpdateInfo {
  version: string;
}

export type UpdatePhase = "available" | "downloading" | "ready";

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

/**
 * Supersede rule: once a download starts or finishes, a newer release found later does not replace
 * the pinned handle, so it does not replace the shown version either.
 */
export function nextUpdatePhase(
  current: { phase: UpdatePhase | null; version: string | null },
  info: UpdateInfo | null,
): { phase: UpdatePhase | null; version: string | null } {
  if (!info) return current;
  if (current.phase === "downloading" || current.phase === "ready") return current;
  if (info.version !== current.version) return { phase: "available", version: info.version };
  return current;
}

/** Downloads the pinned update. Calls onProgress with 0-100, held at 99 until the download finishes. */
export async function downloadUpdate(onProgress: (pct: number) => void): Promise<void> {
  if (!pending) throw new Error("no pending update");
  let total = 0;
  let received = 0;
  committed = true;
  try {
    await pending.download((event) => {
      if (event.event === "Started") {
        total = event.data.contentLength ?? 0;
        onProgress(0);
      } else if (event.event === "Progress") {
        received += event.data.chunkLength;
        onProgress(total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0);
      } else if (event.event === "Finished") {
        onProgress(100);
      }
    });
  } catch (e) {
    committed = false; // nothing usable on disk: a later attempt may try again
    throw e;
  }
}

/** Installs the downloaded update unless already installed. macOS and Linux keep running; Windows' installer closes the app. */
export async function installUpdate(): Promise<void> {
  if (!pending) throw new Error("no update downloaded");
  if (installed === pending) return;
  await pending.install();
  installed = pending;
}

/**
 * Installs the downloaded update (unless already installed) and relaunches. `draft`: a form is changed now, so the
 * app stays. `installCloses`: Windows' installer closes the app itself, so it is asked before the install too.
 */
export async function restartToUpdate(draft: () => boolean, installCloses: boolean): Promise<void> {
  if (!committed || !pending) throw new Error("no update downloaded");
  if (installCloses && draft()) return;
  await installUpdate();
  if (!draft()) await relaunch();
}

/** Quit: install a downloaded update first (Windows), then quit whatever the install did. */
export async function installBeforeQuit(quit: () => unknown, log: (m: string) => void): Promise<void> {
  if (committed && pending) {
    try {
      await installUpdate();
    } catch (e) {
      log(`install on quit failed: ${e}`);
    }
  }
  await quit();
}
