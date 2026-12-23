import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import Settings, { type Updater } from "./Settings";
import type { Settings as S } from "../types";

vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn().mockResolvedValue("1.2.3") }));

const IDLE: Updater = { phase: null, version: null, progress: 0, check: vi.fn(async () => false), installNow: vi.fn() };

const SAVED: S = { schemaVersion: 1, showInDock: true, openAtLogin: true, autoUpdate: true, syncIntervalSecs: 120, logTimeFormat: "day", trayIcon: "dragons" };

function setup(
  over: Partial<{ os: string; syncEnabled: boolean; loginAvailable: boolean; onChange: (p: object) => Promise<S>; onRestartAll: () => Promise<void>; updater: Updater }> = {},
) {
  const onChange = (over.onChange ?? vi.fn(async (p: object) => ({ ...SAVED, ...p }))) as ReturnType<typeof vi.fn>;
  render(
    <Settings
      settings={SAVED}
      os={over.os ?? "macos"}
      syncEnabled={over.syncEnabled ?? true}
      syncActive
      loginAvailable={over.loginAvailable ?? true}
      onChange={onChange as never}
      onRestartAll={over.onRestartAll ?? (async () => {})}
      updater={over.updater ?? IDLE}
    />,
  );
  return onChange;
}

describe("Settings", () => {
  it("disables Open at login with a hint in a development build", () => {
    setup({ loginAvailable: false });
    expect(screen.getByRole("switch", { name: "Open at login" })).toBeDisabled();
    expect(screen.getByText("Works in the installed app, not in a development build.")).toBeInTheDocument();
  });

  it("enables Open at login when it is available", () => {
    setup();
    expect(screen.getByRole("switch", { name: "Open at login" })).toBeEnabled();
    expect(screen.queryByText("Works in the installed app, not in a development build.")).toBeNull();
  });

  it("shows every setting with its saved value", () => {
    setup();
    expect(screen.getByRole("switch", { name: "Show in Dock" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Open at login" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Install updates automatically" })).toBeChecked();
    expect(screen.getByRole("combobox", { name: "Sync every" })).toHaveValue("120");
  });

  it("hides Show in Dock off macOS", () => {
    setup({ os: "windows" });
    expect(screen.queryByRole("switch", { name: "Show in Dock" })).toBeNull();
    expect(screen.getByRole("switch", { name: "Open at login" })).toBeInTheDocument();
  });

  it.each([
    ["Show in Dock", { showInDock: false }],
    ["Open at login", { openAtLogin: false }],
    ["Install updates automatically", { autoUpdate: false }],
  ])("turning %s off saves just that field", async (name, patch) => {
    const onChange = setup();
    fireEvent.click(screen.getByRole("switch", { name }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(patch));
  });

  it("changing the interval saves it in seconds", async () => {
    const onChange = setup();
    fireEvent.change(screen.getByRole("combobox", { name: "Sync every" }), { target: { value: "300" } });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ syncIntervalSecs: 300 }));
  });

  it("offers an interval the file holds even when it is not in the list", () => {
    render(<Settings settings={{ ...SAVED, syncIntervalSecs: 45 }} os="macos" syncEnabled syncActive loginAvailable onChange={vi.fn()} onRestartAll={vi.fn()} updater={IDLE} />);
    expect(screen.getByRole("combobox", { name: "Sync every" })).toHaveValue("45");
  });

  it("says sync is off where it is off", () => {
    setup({ syncEnabled: false });
    expect(screen.getByText("Sync is off on this system.")).toBeInTheDocument();
  });

  it("shows the error and puts the switch back when a save fails", async () => {
    const onChange = setup({ onChange: vi.fn().mockRejectedValue("disk full") });
    const sw = screen.getByRole("switch", { name: "Open at login" });
    fireEvent.click(sw);
    expect(await screen.findByText("Could not save: disk full")).toBeInTheDocument();
    expect(sw).toBeChecked();
    expect(onChange).toHaveBeenCalledTimes(1);
    // Back in the other direction: a later good save clears the error.
    onChange.mockResolvedValueOnce({ ...SAVED, openAtLogin: false });
    fireEvent.click(sw);
    await waitFor(() => expect(screen.queryByText(/Could not save/)).toBeNull());
  });

  it("restarts all Claude windows from a button with its hint", async () => {
    const onRestartAll = vi.fn(async () => {});
    setup({ onRestartAll });
    expect(screen.getByText("Use after a Claude update.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Restart all Claude windows" }));
    await waitFor(() => expect(onRestartAll).toHaveBeenCalledTimes(1));
  });

  it("hides the restart button off macOS", () => {
    setup({ os: "windows" });
    expect(screen.queryByRole("button", { name: "Restart all Claude windows" })).toBeNull();
  });

  it("shows what the restart reports, and frees the button again", async () => {
    setup({ onRestartAll: vi.fn().mockRejectedValue("Work did not quit. Quit it yourself.") });
    const b = screen.getByRole("button", { name: "Restart all Claude windows" });
    fireEvent.click(b);
    expect(await screen.findByText("Work did not quit. Quit it yourself.")).toBeInTheDocument();
    expect(b).toBeEnabled();
  });

  describe("update section", () => {
    it("shows the app version", async () => {
      setup();
      expect(await screen.findByText("Lydra v1.2.3")).toBeInTheDocument();
    });

    it("idle shows Check for updates, then Checking…, then Up to date", async () => {
      let done!: (v: boolean) => void;
      const check = vi.fn(() => new Promise<boolean>((r) => (done = r)));
      setup({ updater: { ...IDLE, check } });
      fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
      expect(await screen.findByRole("button", { name: "Checking…" })).toBeDisabled();
      done(false);
      expect(await screen.findByText("Up to date")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Check for updates" })).toBeEnabled();
    });

    it("a failed check shows Check failed", async () => {
      setup({ updater: { ...IDLE, check: vi.fn().mockRejectedValue(new Error("x")) } });
      fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
      expect(await screen.findByText("Check failed")).toBeInTheDocument();
    });

    it("shows download progress", () => {
      setup({ updater: { ...IDLE, phase: "downloading", version: "2.0.0", progress: 42 } });
      expect(screen.getByText("Downloading… 42%")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Check for updates" })).toBeNull();
    });

    it.each([["available"], ["ready"]] as const)("%s shows the version and Install & restart", (phase) => {
      const installNow = vi.fn();
      setup({ updater: { ...IDLE, phase, version: "2.0.0", installNow } });
      expect(screen.getByText(`v2.0.0 ${phase}`)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Install & restart" }));
      expect(installNow).toHaveBeenCalledTimes(1);
    });
  });
});
