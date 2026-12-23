import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({
  getStatus: vi.fn(),
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
  trayIcons: vi.fn(async () => null),
  syncNow: vi.fn(),
  openAccount: vi.fn(),
  saveFrame: vi.fn(),
  addAccount: vi.fn(),
  removeAccount: vi.fn(),
  restartAllClaude: vi.fn(),
  onNavigate: vi.fn().mockResolvedValue(() => {}),
  onRequestQuit: vi.fn().mockResolvedValue(() => {}),
  logMessage: vi.fn().mockResolvedValue(undefined),
  quitApp: vi.fn().mockResolvedValue(undefined),
  CHANNELS_CHANGED: "lydra:channels-changed",
  hubEditJob: vi.fn(async () => null),
}));
vi.mock("./update", async () => ({
  checkForUpdate: vi.fn().mockResolvedValue(null),
  downloadUpdate: vi.fn().mockResolvedValue(undefined),
  installUpdate: vi.fn().mockResolvedValue(undefined),
  nextUpdatePhase: (await vi.importActual<typeof import("./update")>("./update")).nextUpdatePhase,
  restartToUpdate: vi.fn().mockResolvedValue(undefined),
  installBeforeQuit: vi.fn().mockResolvedValue(undefined),
}));

import App from "./App";
import { EditForm } from "./components/JobChange";
import * as api from "./api";
import * as update from "./update";
import { HOME, NOW, payload, WORK } from "./test/fixtures";
import type { SettingsView, StatusPayload } from "./types";

const SETTINGS: SettingsView = {
  settings: { schemaVersion: 1, showInDock: true, openAtLogin: true, autoUpdate: true, syncIntervalSecs: 120, logTimeFormat: "day", trayIcon: "dragons" },
  os: "macos",
  loginAvailable: true,
  warning: null,
};
const mocked = <T extends (...a: never[]) => unknown>(f: T) => f as unknown as ReturnType<typeof vi.fn>;

/** Opens an account row's details. */
async function expand(name: string) {
  const row = await screen.findByRole("group", { name: `${name} account` });
  fireEvent.click(within(row).getAllByRole("button", { expanded: false })[0]);
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  mocked(api.getStatus).mockReset().mockResolvedValue(payload([WORK, HOME]));
  mocked(api.getSettings).mockReset().mockResolvedValue(SETTINGS);
  mocked(api.openAccount).mockReset().mockResolvedValue(undefined);
  mocked(api.syncNow).mockReset().mockResolvedValue(undefined);
  mocked(api.updateSettings).mockReset();
  mocked(update.checkForUpdate).mockReset().mockResolvedValue(null);
  mocked(update.downloadUpdate).mockReset().mockResolvedValue(undefined);
  mocked(update.installUpdate).mockReset().mockResolvedValue(undefined);
  mocked(update.restartToUpdate).mockClear();
});
afterEach(() => vi.useRealTimers());

describe("App", () => {
  it("shows task warnings in the attention block", async () => {
    mocked(api.getStatus).mockResolvedValue(payload([WORK], { taskWarnings: ["Task Daily is on in Work and Home. It runs twice."] }));
    render(<App />);
    const region = await screen.findByRole("region", { name: "Needs attention" });
    expect(within(region).getByText("Task Daily is on in Work and Home. It runs twice.")).toBeInTheDocument();
  });

  it("tells a sign-in card that another account runs", async () => {
    mocked(api.getStatus).mockResolvedValue(payload([{ ...WORK, running: true }, { ...HOME, resolved: false }]));
    render(<App />);
    const card = await screen.findByRole("group", { name: "Home account" });
    expect(within(card).getByText(/Quit your other Claude windows/)).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Work account" })).queryByText(/Quit your other Claude windows/)).toBeNull();
  });

  it("renders one card per account", async () => {
    render(<App />);
    expect(await screen.findByRole("group", { name: "Work account" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Home account" })).toBeInTheDocument();
  });

  it("shows an empty state with no accounts", async () => {
    mocked(api.getStatus).mockResolvedValue(payload([]));
    render(<App />);
    expect(await screen.findByText("No accounts yet")).toBeInTheDocument();
    expect(screen.getByText("Accounts are read from /cfg/lydra/accounts.json.")).toBeInTheDocument();
  });

  it("puts each account's problem on its own row, and task warnings in the attention block", async () => {
    const nearly = { ...WORK, limits: [{ ...WORK.limits[0], pct: 90, alert: "hot" as const }], split: null };
    mocked(api.getStatus).mockResolvedValue(
      payload([nearly, { ...HOME, resolved: false }], { taskWarnings: ["Task A is on in Work and Home. It runs twice."] }),
    );
    render(<App />);
    const block = await screen.findByRole("region", { name: "Needs attention" });
    expect(within(block).getByText("Task A is on in Work and Home. It runs twice.")).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Home account" })).getByText("Sign in to this account in Claude")).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Work account" })).getByText("5-hour at 90% · resets in 1h 29m")).toBeInTheDocument();
  });

  it("an old reading raises no attention item, only its quiet age line", async () => {
    mocked(api.getStatus).mockResolvedValue(payload([{ ...HOME, state: "ok", at: NOW - 5 * 86_400_000 }]));
    render(<App />);
    expect(await screen.findByText("Updated 5 d ago")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
  });

  it("Add account opens the form, adds, refreshes and closes", async () => {
    mocked(api.addAccount).mockResolvedValue(undefined);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Add account" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Client" } });
    const before = mocked(api.getStatus).mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(api.addAccount).toHaveBeenCalledWith("Client"));
    await waitFor(() => expect(screen.queryByLabelText("Name")).toBeNull());
    expect(mocked(api.getStatus).mock.calls.length).toBeGreaterThan(before);
  });

  it("Add account shows the backend's refusal and keeps the form", async () => {
    mocked(api.addAccount).mockRejectedValue("Disk is full.");
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Add account" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Client" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText("Disk is full.")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toBeInTheDocument();
  });

  it("Remove from Lydra goes through the api after the confirm, then refreshes", async () => {
    mocked(api.removeAccount).mockResolvedValue(undefined);
    render(<App />);
    await expand("Home");
    fireEvent.click(within(screen.getByRole("group", { name: "Home account" })).getByRole("button", { name: "Remove from Lydra" }));
    expect(api.removeAccount).not.toHaveBeenCalled();
    const before = mocked(api.getStatus).mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(api.removeAccount).toHaveBeenCalledWith("home", false));
    await waitFor(() => expect(mocked(api.getStatus).mock.calls.length).toBeGreaterThan(before));
  });

  it("a failed removal shows the reason on the card", async () => {
    mocked(api.removeAccount).mockRejectedValue("A sync is running. Try again in a moment.");
    render(<App />);
    await expand("Home");
    fireEvent.click(within(screen.getByRole("group", { name: "Home account" })).getByRole("button", { name: "Remove from Lydra" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("A sync is running. Try again in a moment.")).toBeInTheDocument();
  });

  it("has no attention block when all is well", async () => {
    render(<App />);
    await screen.findByRole("group", { name: "Work account" });
    // WORK has a warn row, so use a quiet account.
    mocked(api.getStatus).mockResolvedValue(payload([HOME]));
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByRole("group", { name: "Work account" })).toBeNull());
    expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
  });

  it("refreshes every 30 s and when the window gets focus", async () => {
    vi.useFakeTimers();
    render(<App />);
    await flush();
    expect(api.getStatus).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(api.getStatus).toHaveBeenCalledTimes(2);
    fireEvent.focus(window);
    await flush();
    expect(api.getStatus).toHaveBeenCalledTimes(3);
  });

  it("drops a result older than the latest request", async () => {
    let first!: (p: StatusPayload) => void;
    mocked(api.getStatus)
      .mockReset()
      .mockImplementationOnce(() => new Promise<StatusPayload>((r) => (first = r)))
      .mockResolvedValueOnce(payload([HOME]));
    render(<App />);
    await flush();
    fireEvent.focus(window); // the second, newer request
    expect(await screen.findByRole("group", { name: "Home account" })).toBeInTheDocument();
    await act(async () => first(payload([WORK]))); // the old one lands late
    expect(screen.queryByRole("group", { name: "Work account" })).toBeNull();
    expect(screen.getByRole("group", { name: "Home account" })).toBeInTheDocument();
  });

  it("keeps the cards and shows an error when a refresh fails", async () => {
    render(<App />);
    await screen.findByRole("group", { name: "Work account" });
    mocked(api.getStatus).mockRejectedValueOnce("boom");
    fireEvent.focus(window);
    expect(await screen.findByText("Could not read status: boom")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Work account" })).toBeInTheDocument();
    // And back: a good refresh clears it.
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByText(/Could not read status/)).toBeNull());
  });

  it("Open shows the opening state, then refreshes", async () => {
    let done!: () => void;
    mocked(api.openAccount).mockImplementation(() => new Promise<void>((r) => (done = r)));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Open Work, 2 new" }));
    expect(screen.getByRole("button", { name: "Opening Work" })).toBeDisabled();
    const calls = mocked(api.getStatus).mock.calls.length;
    await act(async () => done());
    expect(await screen.findByRole("button", { name: "Open Work, 2 new" })).toBeEnabled();
    expect(mocked(api.getStatus).mock.calls.length).toBeGreaterThan(calls);
  });

  it("a failed Open shows its own error line on that card, and the next Open clears it", async () => {
    mocked(api.openAccount).mockRejectedValueOnce("Claude did not quit in 30 s. Quit it to load new sessions.");
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Open Work, 2 new" }));
    const line = await screen.findByText("Claude did not quit in 30 s. Quit it to load new sessions.");
    expect(within(screen.getByRole("group", { name: "Work account" })).getByText(line.textContent!)).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Home account" })).queryByText(line.textContent!)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open Work, 2 new" }));
    await waitFor(() => expect(screen.queryByText(line.textContent!)).toBeNull());
  });

  it("saving a frame goes through the api and refreshes", async () => {
    mocked(api.saveFrame).mockResolvedValue(undefined);
    render(<App />);
    await expand("Work");
    fireEvent.click(within(screen.getByRole("group", { name: "Work account" })).getByRole("button", { name: "Edit label and color" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.saveFrame).toHaveBeenCalledWith("work", "#9333ea", "WORK"));
  });

  it("shows the last sync line and Sync now asks for a pass", async () => {
    mocked(api.getStatus).mockResolvedValue(
      payload([HOME], { sync: { atMs: NOW, ok: true, dry: false }, syncLine: "Synced at 12:00 · 2 updated, 1 new" }),
    );
    render(<App />);
    // The text comes from the backend: the window does not build its own.
    expect(await screen.findByText("Synced at 12:00 · 2 updated, 1 new")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sync now" })).toHaveClass("nowrap");
    expect(screen.queryByRole("heading", { name: "Lydra" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
    await waitFor(() => expect(api.syncNow).toHaveBeenCalled());
  });

  it("flags a failed sync", async () => {
    mocked(api.getStatus).mockResolvedValue(
      payload([HOME], {
        sync: { atMs: NOW, ok: false, dry: false },
        syncLine: "Sync failed at 12:00 · disk full",
      }),
    );
    render(<App />);
    const line = await screen.findByText("Sync failed at 12:00 · disk full");
    expect(line).toHaveClass("bad");
  });

  it("the gear opens Settings and Back returns", async () => {
    mocked(api.getSettings).mockResolvedValue({ ...SETTINGS, os: "windows" });
    render(<App />);
    await screen.findByRole("group", { name: "Work account" });
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(await screen.findByRole("switch", { name: "Open at login" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Work account" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to Accounts" }));
    expect(await screen.findByRole("group", { name: "Work account" })).toBeInTheDocument();
  });

  it("the tray's Settings item navigates to the page", async () => {
    let nav!: (p: string) => void;
    mocked(api.onNavigate).mockImplementation(async (cb: (p: string) => void) => {
      nav = cb;
      return () => {};
    });
    render(<App />);
    await screen.findByRole("group", { name: "Work account" });
    act(() => nav("settings"));
    expect(await screen.findByRole("switch", { name: "Open at login" })).toBeInTheDocument();
  });

  it("saves a setting through the api and keeps the result", async () => {
    mocked(api.updateSettings).mockResolvedValue({ ...SETTINGS.settings, autoUpdate: false });
    render(<App />);
    await screen.findByRole("group", { name: "Work account" });
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("switch", { name: "Install updates automatically" }));
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ autoUpdate: false }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Install updates automatically" })).not.toBeChecked());
  });

  it("with automatic updates off the start check runs and nothing downloads", async () => {
    mocked(api.getSettings).mockResolvedValue({ ...SETTINGS, settings: { ...SETTINGS.settings, autoUpdate: false } });
    mocked(update.checkForUpdate).mockResolvedValue({ version: "2.0.0" });
    render(<App />);
    await waitFor(() => expect(update.checkForUpdate).toHaveBeenCalledTimes(1));
    await flush();
    await flush();
    expect(update.downloadUpdate).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull();
  });

  it("with automatic updates on it downloads, installs on macOS and shows Restart to update", async () => {
    mocked(update.checkForUpdate).mockResolvedValue({ version: "2.0.0" });
    render(<App />);
    const btn = await screen.findByRole("button", { name: "Restart to update" });
    expect(update.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(update.installUpdate).toHaveBeenCalledTimes(1);
    fireEvent.click(btn);
    await waitFor(() => expect(update.restartToUpdate).toHaveBeenCalled());
  });

  it("on Windows it downloads but does not install mid-session", async () => {
    mocked(api.getSettings).mockResolvedValue({ ...SETTINGS, os: "windows" });
    mocked(update.checkForUpdate).mockResolvedValue({ version: "2.0.0" });
    render(<App />);
    await screen.findByRole("button", { name: "Restart to update" });
    expect(update.installUpdate).not.toHaveBeenCalled();
  });

  it("Settings offers Install & restart when a release waits, and it downloads then restarts", async () => {
    mocked(api.getSettings).mockResolvedValue({ ...SETTINGS, settings: { ...SETTINGS.settings, autoUpdate: false } });
    mocked(update.checkForUpdate).mockResolvedValue({ version: "2.0.0" });
    render(<App />);
    await screen.findByRole("group", { name: "Work account" });
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(await screen.findByText("v2.0.0 available")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Install & restart" }));
    await waitFor(() => expect(update.restartToUpdate).toHaveBeenCalled());
    expect(update.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it("has no restart button before an update is ready", async () => {
    render(<App />);
    await screen.findByRole("group", { name: "Work account" });
    expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull();
  });

  it("sends a failed check to the backend log", async () => {
    mocked(update.checkForUpdate).mockRejectedValue(new Error("boom"));
    render(<App />);
    await waitFor(() => expect(api.logMessage).toHaveBeenCalledWith(expect.stringContaining("update check failed: Error: boom")));
  });

  it("a quit request installs a downloaded update first, then quits", async () => {
    let quit!: () => void;
    mocked(api.onRequestQuit).mockImplementation(async (cb: () => void) => {
      quit = cb;
      return () => {};
    });
    render(<App />);
    await screen.findByRole("group", { name: "Work account" });
    act(() => quit());
    await waitFor(() => expect(update.installBeforeQuit).toHaveBeenCalledWith(api.quitApp, expect.any(Function)));
  });

  it("a job edit sends only what the owner touched, never a command the field cannot hold", async () => {
    const job = {
      name: "j", schedule: { at: ["09:00"], weekdays: [] }, cmd: ["sh", "-c", "a\nb", ""], cwd: null, env: {}, timeoutSecs: 100,
      state: "enabled" as const, createdBy: "agent",
    };
    const hubJob = { job, specHash: null, change: null, running: false, run: { lastRunAt: null, lastExit: null, nextRunAt: null, interrupted: false } };
    const m = { name: null, url: null, fingerprint: null, state: "online" as const };
    const props = { m, onDone: () => {}, onCancel: () => {} };
    const { rerender } = render(<EditForm {...props} j={hubJob} />);
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    expect(screen.getByLabelText(/Command/)).toHaveAttribute("readonly");
    // Another edit lands while the form is open.
    rerender(<EditForm {...props} j={{ ...hubJob, job: { ...job, timeoutSecs: 300 } }} />);
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Times"), { target: { value: "10:00" } });
    fireEvent.click(save);
    await flush();
    expect(api.hubEditJob).toHaveBeenCalledWith(null, "j", { schedule: { at: ["10:00"], weekdays: [] } });
  });

  it("shows a settings file warning once", async () => {
    mocked(api.getSettings).mockResolvedValue({ ...SETTINGS, warning: "The settings file is not valid. Lydra started with defaults." });
    render(<App />);
    expect(await screen.findByText(/The settings file is not valid/)).toBeInTheDocument();
  });
});
