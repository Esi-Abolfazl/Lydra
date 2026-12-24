import { beforeEach, describe, expect, it, vi } from "vitest";

const check = vi.fn();
const relaunch = vi.fn();
vi.mock("@tauri-apps/plugin-updater", () => ({ check: (...a: unknown[]) => check(...a) }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: (...a: unknown[]) => relaunch(...a) }));

import { checkForUpdate, downloadUpdate, installBeforeQuit, installUpdate, nextUpdatePhase, resetUpdateState, restartToUpdate } from "./update";

const calls: string[] = [];
function fakeUpdate(version: string) {
  return {
    version,
    download: vi.fn(async (cb?: (e: unknown) => void) => {
      calls.push(`download ${version}`);
      events.forEach((e) => cb?.(e));
    }),
    install: vi.fn(async () => void calls.push(`install ${version}`)),
  };
}
let events: unknown[] = [];
// One automatic round as App runs it: check, download, install unless on Windows.
async function autoUpdateOnce(os: string): Promise<boolean> {
  if (!(await checkForUpdate())) return false;
  await downloadUpdate(() => {});
  if (os !== "windows") await installUpdate();
  return true;
}

beforeEach(() => {
  resetUpdateState();
  check.mockReset();
  relaunch.mockReset().mockImplementation(async () => void calls.push("relaunch"));
  calls.length = 0;
  events = [];
});

describe("auto update", () => {
  it("a newer release found after the download waits: the downloaded handle is the one that installs", async () => {
    const first = fakeUpdate("2.0.0");
    check.mockResolvedValue(first);
    await autoUpdateOnce("windows");
    const newer = fakeUpdate("2.1.0");
    check.mockResolvedValue(newer);
    expect(await checkForUpdate()).toEqual({ version: "2.1.0" });
    await restartToUpdate(() => false, false);
    expect(first.install).toHaveBeenCalledTimes(1);
    expect(newer.install).not.toHaveBeenCalled();
  });

  it("installs the downloaded update before quitting on Windows, then quits", async () => {
    check.mockResolvedValue(fakeUpdate("2.0.0"));
    await autoUpdateOnce("windows");
    const quit = vi.fn(async () => void calls.push("quit"));
    await installBeforeQuit(quit, vi.fn());
    expect(calls).toEqual(["download 2.0.0", "install 2.0.0", "quit"]);
  });

  it("quits at once when no update was downloaded", async () => {
    const quit = vi.fn();
    await installBeforeQuit(quit, vi.fn());
    expect(quit).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
  });

  it("still quits, and logs, when the install fails", async () => {
    const u = fakeUpdate("2.0.0");
    u.install.mockRejectedValue(new Error("disk"));
    check.mockResolvedValue(u);
    await autoUpdateOnce("windows");
    const quit = vi.fn();
    const log = vi.fn();
    await installBeforeQuit(quit, log);
    expect(quit).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("disk"));
  });

  it("restart installs when needed, then relaunches", async () => {
    check.mockResolvedValue(fakeUpdate("2.0.0"));
    await autoUpdateOnce("windows");
    calls.length = 0;
    await restartToUpdate(() => false, false);
    expect(calls).toEqual(["install 2.0.0", "relaunch"]);
  });

  it("restart after an install on macOS only relaunches", async () => {
    check.mockResolvedValue(fakeUpdate("2.0.0"));
    await autoUpdateOnce("macos");
    calls.length = 0;
    await restartToUpdate(() => false, false);
    expect(calls).toEqual(["relaunch"]);
  });

  it("restart with nothing downloaded is an error", async () => {
    await expect(restartToUpdate(() => false, false)).rejects.toThrow("no update");
  });


  it("on macOS the round downloads then installs; on Windows it only downloads", async () => {
    check.mockResolvedValue(fakeUpdate("2.0.0"));
    await autoUpdateOnce("macos");
    expect(calls).toEqual(["download 2.0.0", "install 2.0.0"]);
    resetUpdateState();
    calls.length = 0;
    check.mockResolvedValue(fakeUpdate("2.0.0"));
    await autoUpdateOnce("windows");
    expect(calls).toEqual(["download 2.0.0"]);
  });

  it("an up-to-date answer is null, a real failure throws", async () => {
    check.mockRejectedValue(new Error("Your app is up to date"));
    expect(await checkForUpdate()).toBeNull();
    check.mockRejectedValue(new Error("bad signature"));
    await expect(checkForUpdate()).rejects.toThrow("bad signature");
  });

  it("reports download progress, held at 99 until Finished", async () => {
    events = [
      { event: "Started", data: { contentLength: 200 } },
      { event: "Progress", data: { chunkLength: 100 } },
      { event: "Progress", data: { chunkLength: 100 } },
      { event: "Finished" },
    ];
    check.mockResolvedValue(fakeUpdate("2.0.0"));
    await checkForUpdate();
    const seen: number[] = [];
    await downloadUpdate((p) => seen.push(p));
    expect(seen).toEqual([0, 50, 99, 100]);
  });

  it("a newer release found after the download starts does not replace the pinned handle", async () => {
    const first = fakeUpdate("2.0.0");
    check.mockResolvedValue(first);
    await checkForUpdate();
    await downloadUpdate(() => {});
    const newer = fakeUpdate("2.1.0");
    check.mockResolvedValue(newer);
    await checkForUpdate();
    await installUpdate();
    expect(first.install).toHaveBeenCalledTimes(1);
    expect(newer.install).not.toHaveBeenCalled();
  });

  it("a failed download resets the pin so a later attempt works", async () => {
    const first = fakeUpdate("2.0.0");
    first.download.mockRejectedValueOnce(new Error("net"));
    check.mockResolvedValue(first);
    await checkForUpdate();
    await expect(downloadUpdate(() => {})).rejects.toThrow("net");
    const newer = fakeUpdate("2.1.0");
    check.mockResolvedValue(newer);
    await checkForUpdate();
    await downloadUpdate(() => {});
    expect(newer.download).toHaveBeenCalledTimes(1);
  });

  it("downloading with nothing pending is an error", async () => {
    await expect(downloadUpdate(() => {})).rejects.toThrow("no pending");
  });
});

describe("nextUpdatePhase", () => {
  const none = { phase: null, version: null };
  it("keeps state without info", () => expect(nextUpdatePhase(none, null)).toBe(none));
  it("a new version is available", () =>
    expect(nextUpdatePhase(none, { version: "2.0.0" })).toEqual({ phase: "available", version: "2.0.0" }));
  it.each(["downloading", "ready"] as const)("a newer release does not replace %s", (phase) => {
    const cur = { phase, version: "2.0.0" };
    expect(nextUpdatePhase(cur, { version: "2.1.0" })).toBe(cur);
  });
});
