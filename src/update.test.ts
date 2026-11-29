import { beforeEach, describe, expect, it, vi } from "vitest";

const check = vi.fn();
const relaunch = vi.fn();
vi.mock("@tauri-apps/plugin-updater", () => ({ check: (...a: unknown[]) => check(...a) }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: (...a: unknown[]) => relaunch(...a) }));

import { autoUpdateOnce, checkForUpdate, installBeforeQuit, resetUpdateState, restartToUpdate } from "./update";

const calls: string[] = [];
function fakeUpdate(version: string) {
  return {
    version,
    download: vi.fn(async () => void calls.push(`download ${version}`)),
    install: vi.fn(async () => void calls.push(`install ${version}`)),
  };
}
const hooks = () => ({ onReady: vi.fn(), log: vi.fn() });

beforeEach(() => {
  resetUpdateState();
  check.mockReset();
  relaunch.mockReset().mockImplementation(async () => void calls.push("relaunch"));
  calls.length = 0;
});

describe("auto update", () => {
  it("downloads and installs on macOS, then reports it ready", async () => {
    const u = fakeUpdate("2.0.0");
    check.mockResolvedValue(u);
    const h = hooks();
    await autoUpdateOnce("macos", h);
    expect(calls).toEqual(["download 2.0.0", "install 2.0.0"]);
    expect(h.onReady).toHaveBeenCalledWith("2.0.0");
  });

  it("skips a version it already installed on the next check", async () => {
    const u = fakeUpdate("2.0.0");
    check.mockResolvedValue(u);
    await autoUpdateOnce("macos", hooks());
    const h = hooks();
    await autoUpdateOnce("macos", h);
    expect(u.download).toHaveBeenCalledTimes(1);
    expect(u.install).toHaveBeenCalledTimes(1);
    expect(h.onReady).not.toHaveBeenCalled();
  });

  it("a newer release found after the download waits: the downloaded handle is the one that installs", async () => {
    const first = fakeUpdate("2.0.0");
    check.mockResolvedValue(first);
    await autoUpdateOnce("windows", hooks());
    const newer = fakeUpdate("2.1.0");
    check.mockResolvedValue(newer);
    expect(await checkForUpdate()).toEqual({ version: "2.1.0" });
    await restartToUpdate();
    expect(first.install).toHaveBeenCalledTimes(1);
    expect(newer.install).not.toHaveBeenCalled();
  });

  it("on Windows it downloads but never installs mid-session", async () => {
    const u = fakeUpdate("2.0.0");
    check.mockResolvedValue(u);
    const h = hooks();
    await autoUpdateOnce("windows", h);
    expect(calls).toEqual(["download 2.0.0"]);
    expect(h.onReady).toHaveBeenCalledWith("2.0.0");
  });

  it("installs the downloaded update before quitting on Windows, then quits", async () => {
    check.mockResolvedValue(fakeUpdate("2.0.0"));
    await autoUpdateOnce("windows", hooks());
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
    await autoUpdateOnce("windows", hooks());
    const quit = vi.fn();
    const log = vi.fn();
    await installBeforeQuit(quit, log);
    expect(quit).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("disk"));
  });

  it("restart installs when needed, then relaunches", async () => {
    check.mockResolvedValue(fakeUpdate("2.0.0"));
    await autoUpdateOnce("windows", hooks());
    calls.length = 0;
    await restartToUpdate();
    expect(calls).toEqual(["install 2.0.0", "relaunch"]);
  });

  it("restart after an install on macOS only relaunches", async () => {
    check.mockResolvedValue(fakeUpdate("2.0.0"));
    await autoUpdateOnce("macos", hooks());
    calls.length = 0;
    await restartToUpdate();
    expect(calls).toEqual(["relaunch"]);
  });

  it("restart with nothing downloaded is an error", async () => {
    await expect(restartToUpdate()).rejects.toThrow("no update");
  });

  it("a failed check goes to the log, not the console, and nothing throws", async () => {
    check.mockRejectedValue(new Error("bad signature"));
    const h = hooks();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await autoUpdateOnce("macos", h);
    expect(h.log).toHaveBeenCalledWith(expect.stringContaining("bad signature"));
    expect(warn).not.toHaveBeenCalled();
    expect(h.onReady).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("an up-to-date answer is not a failure", async () => {
    check.mockRejectedValue(new Error("Your app is up to date"));
    const h = hooks();
    await autoUpdateOnce("macos", h);
    expect(h.log).not.toHaveBeenCalled();
  });

  it("no release means nothing to do", async () => {
    check.mockResolvedValue(null);
    const h = hooks();
    await autoUpdateOnce("macos", h);
    expect(h.onReady).not.toHaveBeenCalled();
  });
});
