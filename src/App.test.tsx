import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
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
  setNeedsYou: vi.fn(async () => undefined),
  hubJobAct: vi.fn(async () => null),
  hubChangeAct: vi.fn(async () => null),
  hubJobLog: vi.fn(async () => ({ lines: [] })),
  hubSources: vi.fn(async () => []),
  hubChannels: vi.fn(async () => ({ channels: [], kinds: [] })),
  hubPutChannel: vi.fn(async () => null),
  logMessage: vi.fn().mockResolvedValue(undefined),
  quitApp: vi.fn().mockResolvedValue(undefined),
  hubEditJob: vi.fn(async () => null),
  hubMachines: vi.fn().mockRejectedValue("No hub in this test."),
  // Each machine's status, as the list mock describes it.
  hubMachineStatus: vi.fn(async (host: string | null) => {
    const { hubMachines } = await import("./api");
    return (await hubMachines()).machines.find((m) => m.name === host);
  }),
  hubHistory: vi.fn(async () => []),
  hubAgents: vi.fn(async () => []),
  hubJobs: vi.fn(async () => []),
  hubDeleteNotes: vi.fn(async () => ({ removed: 1 })),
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
import NeedsDetails from "./components/NeedsDetails";
import JobDetails from "./components/JobDetails";
import { other, useHub, type HubData } from "./useHub";
import * as api from "./api";
import * as update from "./update";
import { HOME, NOW, payload, WORK } from "./test/fixtures";
import type { HubJob, SettingsView, StatusPayload } from "./types";

const SETTINGS: SettingsView = {
  settings: { schemaVersion: 1, showInDock: true, openAtLogin: true, autoUpdate: true, syncIntervalSecs: 120, logTimeFormat: "day", trayIcon: "dragons" },
  os: "macos",
  loginAvailable: true,
  warning: null,
};
const mocked = <T extends (...a: never[]) => unknown>(f: T) => f as unknown as ReturnType<typeof vi.fn>;

/** The UI shows an account by its label: the Work fixture's is "WORK". */
const shown = (name: string) => (name === "Work" ? "WORK" : name);
const account = (name: string) => screen.findByRole("row", { name: shown(name) });
const rowOf = (name: string) => screen.getByRole("row", { name: shown(name) });

/** Selects an account and returns its details. */
async function expand(name: string) {
  fireEvent.click(await account(name));
  return screen.getByRole("region", { name: `${shown(name)} details` });
}

/** The row's Open: the selected account has a second one pinned under its details. */
const openIn = async (name: string, label: string) => within(await account(name)).getByRole("button", { name: label });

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
  mocked(api.restartAllClaude).mockReset();
  mocked(api.updateSettings).mockReset();
  mocked(update.checkForUpdate).mockReset().mockResolvedValue(null);
  mocked(update.downloadUpdate).mockReset().mockResolvedValue(undefined);
  mocked(update.installUpdate).mockReset().mockResolvedValue(undefined);
  mocked(update.restartToUpdate).mockClear();
  mocked(api.onNavigate).mockReset().mockResolvedValue(() => {});
  mocked(api.hubMachines).mockReset().mockRejectedValue("No hub in this test.");
  mocked(api.hubJobs).mockReset().mockResolvedValue([]);
  mocked(api.hubHistory).mockReset().mockResolvedValue([]);
  mocked(api.hubEditJob).mockClear();
});
afterEach(() => vi.useRealTimers());

/** The channel and source parts of the hub data, unread. */
const noChannels = { sources: {}, sourceErrors: {}, channelErrors: {}, ops: {}, io: { readSources: async () => {}, dropKey: () => {} } };

/** The question ignores presses for 700 ms after it appeared. */
async function pressConfirm() {
  await new Promise((r) => setTimeout(r, 750));
  fireEvent.click(screen.getByRole("button", { name: "Remove account" }));
}

const online = (name: string | null) => ({ name, url: null, fingerprint: null, state: "online" as const, owner: true });
const failedJob = (name: string): HubJob => ({
  job: { name, schedule: { every: "1h" }, cmd: ["x"], cwd: null, env: {}, timeoutSecs: 60, state: "enabled", createdBy: "agent" },
  specHash: null, change: null, running: false, run: { lastRunAt: "2026-12-24T09:00:00Z", lastExit: "1", nextRunAt: null, interrupted: false },
});
/** This Mac's hub with two failed jobs. */
function twoFailedJobs() {
  mocked(api.hubMachines).mockResolvedValue({ daemon: "enabled", lastRead: {}, readIds: {}, machines: [online(null)] });
  mocked(api.hubJobs).mockResolvedValue([failedJob("alpha"), failedJob("beta")]);
}
const rowById = (id: string) => document.querySelector<HTMLElement>(`[data-row-id="${id}"]`);

describe("App", () => {
  it("shows task warnings in the attention block where there is no Needs You", async () => {
    mocked(api.getSettings).mockResolvedValue({ ...SETTINGS, os: "windows" });
    mocked(api.getStatus).mockResolvedValue(payload([WORK], { taskWarnings: ["Task Daily is on in Work and Home. It runs twice."] }));
    render(<App />);
    const region = await screen.findByRole("region", { name: "Needs attention" });
    expect(within(region).getByText("Task Daily is on in Work and Home. It runs twice.")).toBeInTheDocument();
  });

  it("tells a sign-in card that another account runs", async () => {
    mocked(api.getStatus).mockResolvedValue(payload([{ ...WORK, running: true }, { ...HOME, resolved: false }]));
    render(<App />);
    const card = await account("Home");
    expect(within(card).getByText(/Quit your other Claude windows/)).toBeInTheDocument();
    expect(within(rowOf("Work")).queryByText(/Quit your other Claude windows/)).toBeNull();
  });

  it("renders one card per account", async () => {
    render(<App />);
    expect(await account("Work")).toBeInTheDocument();
    expect(rowOf("Home")).toBeInTheDocument();
  });

  it("shows an empty state with no accounts", async () => {
    mocked(api.getStatus).mockResolvedValue(payload([]));
    render(<App />);
    expect(await screen.findByText("No accounts yet")).toBeInTheDocument();
    expect(screen.getByText("Accounts are read from /cfg/lydra/accounts.json.")).toBeInTheDocument();
  });

  it("puts each account's problem on its own row, and task warnings in the attention block", async () => {
    mocked(api.getSettings).mockResolvedValue({ ...SETTINGS, os: "windows" });
    const nearly = { ...WORK, limits: [{ ...WORK.limits[0], pct: 90, alert: "hot" as const }], split: null };
    mocked(api.getStatus).mockResolvedValue(
      payload([nearly, { ...HOME, resolved: false }], { taskWarnings: ["Task A is on in Work and Home. It runs twice."] }),
    );
    render(<App />);
    const block = await screen.findByRole("region", { name: "Needs attention" });
    expect(within(block).getByText("Task A is on in Work and Home. It runs twice.")).toBeInTheDocument();
    expect(within(rowOf("Home")).getByText("Sign in to this account in Claude")).toBeInTheDocument();
    expect(within(rowOf("Work")).getByText("5-hour at 90% · resets in 1 h 29 min")).toBeInTheDocument();
  });

  it("an old reading raises no attention item, only its quiet age line", async () => {
    mocked(api.getStatus).mockResolvedValue(payload([{ ...HOME, state: "ok", at: NOW - 5 * 86_400_000 }]));
    render(<App />);
    expect(within(await account("Home")).getByText("Updated 5 d ago")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
  });

  it("Add account opens the form, adds, refreshes and closes", async () => {
    mocked(api.addAccount).mockResolvedValue(undefined);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Add account" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Client" } });
    const before = mocked(api.getStatus).mock.calls.length;
    fireEvent.click(screen.getByText("Add account", { selector: "button" }));
    await waitFor(() => expect(api.addAccount).toHaveBeenCalledWith("Client"));
    await waitFor(() => expect(screen.queryByLabelText("Name")).toBeNull());
    expect(mocked(api.getStatus).mock.calls.length).toBeGreaterThan(before);
  });

  it("Add account shows the backend's refusal and keeps the form", async () => {
    mocked(api.addAccount).mockRejectedValue("Disk is full.");
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Add account" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Client" } });
    fireEvent.click(screen.getByText("Add account", { selector: "button" }));
    expect(await screen.findByText("Disk is full.")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toBeInTheDocument();
  });

  it("+ on a changed label asks first and keeps the text", async () => {
    render(<App />);
    const work = await expand("Work");
    fireEvent.click(within(work).getByRole("button", { name: "Edit label and color" }));
    fireEvent.change(screen.getByLabelText("Label"), { target: { value: "zz" } });
    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
    expect(screen.getByText("Discard your changes?")).toBeInTheDocument();
    expect(screen.getByLabelText("Label")).toHaveValue("zz");
    expect(screen.queryByLabelText("Name")).toBeNull();
  });

  it("shows what the restart reports, and frees the button again", async () => {
    mocked(api.restartAllClaude).mockRejectedValue("Work did not quit. Quit it yourself.");
    mocked(api.getStatus).mockResolvedValue(payload([{ ...WORK, running: true }, HOME]));
    render(<App />);
    await account("Work");
    const restartItem = () => {
      fireEvent.click(screen.getByRole("button", { name: "More actions" }));
      return screen.getByRole("menuitem", { name: /Restart all Claude windows/ });
    };
    fireEvent.click(restartItem());
    expect(api.restartAllClaude).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Restart all", { selector: "button" }));
    expect(await screen.findByText("Could not restart Claude windows: Work did not quit. Quit it yourself.")).toBeInTheDocument();
    expect(restartItem()).not.toHaveAttribute("aria-disabled", "true");
  });

  it("Remove account goes through the api after the confirm, then refreshes", async () => {
    mocked(api.removeAccount).mockResolvedValue(undefined);
    render(<App />);
    const home = await expand("Home");
    fireEvent.click(within(home).getByRole("button", { name: "Remove account…" }));
    expect(api.removeAccount).not.toHaveBeenCalled();
    const before = mocked(api.getStatus).mock.calls.length;
    await pressConfirm();
    await waitFor(() => expect(api.removeAccount).toHaveBeenCalledWith("home", false));
    await waitFor(() => expect(mocked(api.getStatus).mock.calls.length).toBeGreaterThan(before));
  });

  it("a failed removal shows the reason in the details", async () => {
    mocked(api.removeAccount).mockRejectedValue("A sync is running. Try again in a moment.");
    render(<App />);
    const home = await expand("Home");
    fireEvent.click(within(home).getByRole("button", { name: "Remove account…" }));
    await pressConfirm();
    expect(await screen.findByText("A sync is running. Try again in a moment.")).toBeInTheDocument();
  });

  it("has no attention block when all is well", async () => {
    render(<App />);
    await account("Work");
    // WORK has a warn row, so use a quiet account.
    mocked(api.getStatus).mockResolvedValue(payload([HOME]));
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByRole("row", { name: "WORK" })).toBeNull());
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
    expect(await account("Home")).toBeInTheDocument();
    await act(async () => first(payload([WORK]))); // the old one lands late
    expect(screen.queryByRole("row", { name: "WORK" })).toBeNull();
    expect(rowOf("Home")).toBeInTheDocument();
  });

  it("keeps the rows and shows an error when a refresh fails", async () => {
    render(<App />);
    await account("Work");
    mocked(api.getStatus).mockRejectedValueOnce("boom");
    fireEvent.focus(window);
    const line = await screen.findByText("Could not read status");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(line).toHaveTextContent("Could not read status: boom");
    expect(rowOf("Work")).toBeInTheDocument();
    // And back: a good refresh clears it.
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByText(/Could not read status/)).toBeNull());
  });

  it("Open shows the opening state, then refreshes", async () => {
    let done!: () => void;
    mocked(api.openAccount).mockImplementation(() => new Promise<void>((r) => (done = r)));
    render(<App />);
    fireEvent.click(await openIn("Work", "Open WORK, 2 new"));
    // Busy, not disabled: it keeps the focus, and a second press starts nothing.
    expect(await openIn("Work", "Opening WORK")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(await openIn("Work", "Opening WORK"));
    expect(api.openAccount).toHaveBeenCalledTimes(1);
    const calls = mocked(api.getStatus).mock.calls.length;
    await act(async () => done());
    await waitFor(async () => expect(await openIn("Work", "Open WORK, 2 new")).not.toHaveAttribute("aria-disabled"));
    expect(mocked(api.getStatus).mock.calls.length).toBeGreaterThan(calls);
  });

  it("a failed Open shows its own error line on that row, and the next Open clears it", async () => {
    mocked(api.openAccount).mockRejectedValueOnce("Claude did not quit in 30 s. Quit it to load new sessions.");
    render(<App />);
    fireEvent.click(await openIn("Work", "Open WORK, 2 new"));
    const text = "Claude did not quit in 30 s. Quit it to load new sessions.";
    await waitFor(() => expect(within(rowOf("Work")).getByRole("alert")).toHaveTextContent(`Could not open: ${text}`));
    expect(within(rowOf("Home")).queryByRole("alert")).toBeNull();
    // The selected account's details say it too.
    expect(within(screen.getByRole("region", { name: "WORK details" })).getByText(text)).toBeInTheDocument();
    fireEvent.click(await openIn("Work", "Open WORK, 2 new"));
    await waitFor(() => expect(screen.queryByText(text, { exact: false })).toBeNull());
  });

  it("saving a frame goes through the api and refreshes", async () => {
    mocked(api.saveFrame).mockResolvedValue(undefined);
    render(<App />);
    const work = await expand("Work");
    fireEvent.click(within(work).getByRole("button", { name: "Edit label and color" }));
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
    const line = await screen.findByText("Sync failed at 12:00");
    expect(line).toHaveClass("bad");
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(line).toHaveTextContent("Sync failed at 12:00 · disk full");
  });

  it("the gear opens Settings and Back returns", async () => {
    mocked(api.getSettings).mockResolvedValue({ ...SETTINGS, os: "windows" });
    render(<App />);
    await account("Work");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(await screen.findByRole("switch", { name: "Open at login" })).toBeInTheDocument();
    expect(screen.queryByRole("row", { name: "WORK" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to Accounts" }));
    expect(await account("Work")).toBeInTheDocument();
    // Restart all exists on macOS only.
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.queryByRole("menuitem", { name: /Restart all/ })).toBeNull();
  });

  it("the tray's Settings item navigates to the page", async () => {
    let nav!: (p: string) => void;
    mocked(api.onNavigate).mockImplementation(async (cb: (p: string) => void) => {
      nav = cb;
      return () => {};
    });
    render(<App />);
    await account("Work");
    act(() => nav("settings"));
    expect(await screen.findByRole("switch", { name: "Open at login" })).toBeInTheDocument();
  });

  it("saves a setting through the api and keeps the result", async () => {
    mocked(api.updateSettings).mockResolvedValue({ ...SETTINGS.settings, autoUpdate: false });
    render(<App />);
    await account("Work");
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

  it("Settings offers Install and restart when a release waits, and it downloads then restarts", async () => {
    mocked(api.getSettings).mockResolvedValue({ ...SETTINGS, settings: { ...SETTINGS.settings, autoUpdate: false } });
    mocked(update.checkForUpdate).mockResolvedValue({ version: "2.0.0" });
    render(<App />);
    await account("Work");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(await screen.findByText("v2.0.0 available")).toBeInTheDocument();
    // It ignores presses for a moment after it appears (useStill).
    await new Promise((r) => setTimeout(r, 750));
    fireEvent.click(screen.getByRole("button", { name: "Install and restart" }));
    await waitFor(() => expect(update.restartToUpdate).toHaveBeenCalled());
    expect(update.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it("has no restart button before an update is ready", async () => {
    render(<App />);
    await account("Work");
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
    await account("Work");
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

  it("Approve sends the hash that was on screen, not the newest polled one", async () => {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
    // Pinned buttons ignore presses for a moment after what they decide appeared.
    const settle = () => vi.advanceTimersByTime(700);
    const m = { name: null, url: null, fingerprint: null, state: "online" as const, owner: true };
    const job = { name: "j", schedule: { every: "1h" }, cmd: ["old"], cwd: null, env: {}, timeoutSecs: 60, state: "pending" as const, createdBy: "agent" };
    const run = { lastRunAt: null, lastExit: null, nextRunAt: null, interrupted: false };
    const data = (j: object) => ({ view: { machines: [m] }, jobs: { ".": [j] }, jobErrors: {}, channels: {}, notes: {}, copies: [], seen: {}, adopted: null, ...noChannels }) as unknown as HubData;
    const pending = (cmd: string, specHash: string) => ({ job: { ...job, cmd: [cmd] }, specHash, change: null, running: false, run });
    const changing = (cmd: string, hash: string) => ({
      job: { ...job, cmd: ["base"], state: "enabled" as const }, specHash: "s", running: false, run,
      change: { job: { ...job, state: "enabled" as const, cmd: [cmd] }, hash, created: "2026-12-24T10:00:00Z", addedBy: null },
    });
    const props = (type: "approval" | "change", j: object) => ({
      item: { id: `${type}/./j`, type, place: "jobs" as const, host: null, name: "j", text: "j wants to run" , head: "j wants to run" },
      d: data(j), status: null, fmt: "day" as const, act: null, opening: new Set<string>(), openErrors: {}, otherRunning: () => false,
      onOpen: () => {}, onShow: () => {}, onMachines: () => {}, onDecide: (_: string, f: () => Promise<unknown>) => void f(),
    });
    /** The newer version turns the button off; "Show new version" turns it on for that version. */
    const review = async (name: string, newer: () => void) => {
      settle();
      newer();
      const button = screen.getByRole("button", { name });
      expect(button.matches(":disabled, [aria-disabled=true]")).toBe(true);
      fireEvent.click(button);
      expect(document.body.textContent).toContain("old");
      fireEvent.click(screen.getByRole("button", { name: "Show new version" }));
      // A poll that changes nothing reviewed keeps the button on.
      newer();
      settle();
      fireEvent.click(screen.getByRole("button", { name }));
      await flush();
    };

    const approval = render(<NeedsDetails {...props("approval", pending("old", "a"))} />);
    await review("Approve and enable", () => approval.rerender(<NeedsDetails {...props("approval", pending("new", "b"))} />));
    expect(api.hubJobAct).toHaveBeenCalledExactlyOnceWith(null, "j", "approve", "b");
    approval.unmount();

    const change = render(<NeedsDetails {...props("change", changing("old", "c"))} />);
    await review("Approve change", () => change.rerender(<NeedsDetails {...props("change", changing("new", "d"))} />));
    expect(api.hubChangeAct).toHaveBeenCalledExactlyOnceWith(null, "j", "approve", "d");
    change.unmount();

    mocked(api.hubJobAct).mockClear();
    const jobs = (j: object) => <JobDetails id="job/./j" d={data(j)} fmt="day" multi={false} decs={{}} onDecide={(_, __, f) => void f()}
      onEditing={() => {}} onEngaged={() => {}} onSaved={() => {}} onChoose={() => {}} leave={(then) => then()} onOpenMachines={() => {}} onAddChannel={() => {}} onNotifications={() => {}} />;
    const list = render(jobs(pending("old", "a")));
    await review("Approve and enable", () => list.rerender(jobs(pending("new", "b"))));
    expect(api.hubJobAct).toHaveBeenCalledExactlyOnceWith(null, "j", "approve", "b");
    vi.useRealTimers();
  });

  it("Approve follows the text on screen: a new one shows from its top, the owner's own Disable keeps it", async () => {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
    const m = { name: null, url: null, fingerprint: null, state: "online" as const, owner: true };
    const job = { name: "j", schedule: { every: "1h" }, cmd: ["base"], cwd: null, env: {}, timeoutSecs: 60, state: "enabled" as const, createdBy: "agent" };
    const at = (state: "enabled" | "disabled", specHash: string, timeoutSecs: number, hash: string) => ({
      job: { ...job, state }, specHash, running: false, run: { lastRunAt: null, lastExit: null, nextRunAt: null, interrupted: false },
      change: { job: { ...job, timeoutSecs }, hash, created: "2026-12-24T10:00:00Z", addedBy: null },
    });
    const view = (j: object) => <JobDetails id="job/./j" d={{ view: { machines: [m] }, jobs: { ".": [j] }, jobErrors: {}, channels: {}, notes: {}, copies: [], seen: {}, adopted: null, ...noChannels } as unknown as HubData}
      fmt="day" multi={false} decs={{}} onDecide={(_, __, f) => void f()} leave={(then) => then()}
      onEditing={() => {}} onEngaged={() => {}} onSaved={() => {}} onChoose={() => {}} onOpenMachines={() => {}} onAddChannel={() => {}} onNotifications={() => {}} />;
    const approve = () => screen.getByRole("button", { name: "Approve change" });
    mocked(api.hubChangeAct).mockClear();
    const r = render(view(at("enabled", "a", 90, "c")));
    // Disabled, nothing the owner reads changed: no notice.
    r.rerender(view(at("disabled", "b", 90, "c")));
    expect(screen.queryByRole("button", { name: "Show new version" })).toBeNull();
    expect(approve()).not.toHaveAttribute("aria-disabled");
    // An agent's change in the same kind of read.
    r.rerender(view(at("enabled", "d", 300, "e")));
    expect(approve()).toHaveAttribute("aria-disabled", "true");
    const scroll = document.querySelector<HTMLElement>(".pane-scroll")!;
    scroll.scrollTop = 500;
    fireEvent.click(screen.getByRole("button", { name: "Show new version" }));
    expect(scroll.scrollTop).toBe(0);
    vi.advanceTimersByTime(700);
    fireEvent.click(approve());
    await flush();
    expect(api.hubChangeAct).toHaveBeenCalledExactlyOnceWith(null, "j", "approve", "e");
    // The owner saves an edit of a pending job, and an agent's edit comes in the same read: it is not the owner's own.
    r.unmount();
    const pending = (specHash: string, cmd: string, timeoutSecs: number) => ({ ...at("enabled", specHash, 90, "c"), change: null, job: { ...job, state: "pending" as const, cmd: [cmd], timeoutSecs } });
    mocked(api.hubEditJob).mockResolvedValueOnce({ result: "pending", job: pending("f", "base", 120).job });
    const own = render(view(pending("a", "base", 60)));
    vi.advanceTimersByTime(700);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await flush();
    own.rerender(view(pending("g", "agents-own", 120)));
    await flush();
    expect(screen.getByRole("button", { name: "Approve and enable" })).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("button", { name: "Show new version" }));
    expect(screen.getByText(/^Changed:/)).toHaveTextContent("Changed: Command");
    vi.useRealTimers();
  });

  it("a lost answer to Add never makes a second channel", async () => {
    mocked(api.hubMachines).mockResolvedValue({ daemon: "enabled", lastRead: {}, machines: [{ name: null, url: null, fingerprint: null, state: "online", owner: true }] });
    const channels: object[] = [];
    mocked(api.hubChannels).mockImplementation(async () => ({ channels: [...channels], kinds: ["webhook"] }));
    mocked(api.hubPutChannel).mockImplementation(async (_host: null, name: string) => {
      channels.push({ name, kind: "webhook", url: "https://hooks.example/a", default: "all", level: "all", secret: false, lastTest: null, lastDelivery: null, storedFor: [] });
      throw "The machine did not answer in time.";
    });
    render(<App />);
    await flush();
    fireEvent.keyDown(window, { key: "6", metaKey: true });
    await flush();
    fireEvent.keyDown(window, { key: "n", metaKey: true });
    fireEvent.change(await screen.findByLabelText("Address"), { target: { value: "https://hooks.example/a" } });
    // The pinned bar ignores presses for 700 ms after it appeared.
    await new Promise((r) => setTimeout(r, 750));
    fireEvent.click(screen.getAllByRole("button", { name: "Add channel" }).at(-1)!);
    await waitFor(() => expect(document.querySelector(".pane-note")).toHaveTextContent("did not answer, but webhook is there"));
    expect(api.hubPutChannel).toHaveBeenCalledTimes(1);
    expect(api.hubPutChannel).toHaveBeenCalledWith(null, "webhook", expect.objectContaining({ expect: "new" }));
    expect(screen.queryByLabelText("Name")).toBeNull();
  });

  it("shows a settings file warning once", async () => {
    mocked(api.getSettings).mockResolvedValue({ ...SETTINGS, warning: "The settings file is not valid. Lydra started with defaults." });
    render(<App />);
    expect(await screen.findByText(/The settings file is not valid/)).toBeInTheDocument();
  });

  it("two fast ⌘⌫ presses and a held key delete one note", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const note = (i: number) => ({
      id: `20261224T10000${i}Z-000000`, ts: `2026-12-24T10:00:0${i}Z`, source: "a.b", title: `Note ${i}`, message: "", level: null, delivered: {},
    });
    mocked(api.hubMachines).mockResolvedValue({ daemon: "enabled", lastRead: {}, machines: [{ name: null, url: null, fingerprint: null, state: "online" }] });
    mocked(api.hubHistory).mockResolvedValue([note(1), note(2), note(3)]);
    render(<App />);
    await account("Work");
    fireEvent.keyDown(window, { key: "3", metaKey: true });
    const press = async (repeat = false) => {
      fireEvent.keyDown(document.activeElement!, { key: "Backspace", metaKey: true, repeat });
      await flush();
    };
    (await screen.findByRole("button", { name: /Note 3/ })).focus();
    await press();
    // The focus moved to the next note, which the second press was not meant for.
    expect(document.activeElement).toHaveTextContent("Note 2");
    await press();
    vi.advanceTimersByTime(700);
    await press(true);
    expect(api.hubDeleteNotes).toHaveBeenCalledExactlyOnceWith(null, [note(3).id]);
    mocked(api.hubMachines).mockRejectedValue("No hub in this test.");
  });

  it("a removed machine takes its notes, jobs and failures with it", async () => {
    mocked(api.hubMachines).mockResolvedValue({ daemon: "enabled", lastRead: {}, readIds: {}, machines: [online(null), online("nas")] });
    mocked(api.hubJobs).mockImplementation(async (host: string | null) => [failedJob(host ?? "local")]);
    mocked(api.hubHistory).mockImplementation(async (host: string | null) => [{ id: "20261224T100000Z-000000", title: host ?? "local" }]);
    // The shared mock reads the list through a dynamic import, which two reads at once do not survive.
    const status = async (host: string | null) => online(host);
    mocked(api.hubMachineStatus).mockImplementationOnce(status).mockImplementationOnce(status);
    const { result, unmount } = renderHook(() => useHub(true));
    await waitFor(() => expect(result.current.data.jobs.nas).toHaveLength(1));
    await waitFor(() => expect(result.current.data.notes.nas).toHaveLength(1));
    act(() => result.current.tell(undefined, other("x", "nas failed", "nas")));
    act(() => result.current.tell(undefined, other("y", "this Mac failed")));
    act(() => result.current.forget("nas"));
    const { data, fails } = result.current;
    expect(data.view!.machines.map((m) => m.name)).toEqual([null]);
    expect([Object.keys(data.notes), Object.keys(data.jobs)]).toEqual([["."], ["."]]);
    expect(fails.map((f) => f.text)).toEqual(["this Mac failed"]);
    unmount();
  });

  it("a tray click opens that item", async () => {
    let nav!: (p: string) => void;
    mocked(api.onNavigate).mockImplementation(async (cb: (p: string) => void) => {
      nav = cb;
      return () => {};
    });
    twoFailedJobs();
    render(<App />);
    await waitFor(() => expect(api.hubJobs).toHaveBeenCalled());
    await flush();
    act(() => nav("needs/job/./beta"));
    await waitFor(() => expect(rowById("needs/job/./beta")).toHaveAttribute("aria-current", "true"));
    expect(rowById("needs/job/./alpha")).not.toHaveAttribute("aria-current");
  });

  it("Back and Forward return to the place and the open item", async () => {
    twoFailedJobs();
    render(<App />);
    await account("Work");
    const press = async (key: string) => {
      fireEvent.keyDown(window, { key, metaKey: true });
      await flush();
    };
    await press("4");
    await waitFor(() => expect(rowById("job/./beta")).not.toBeNull());
    act(() => rowById("job/./beta")!.focus());
    fireEvent.click(rowById("job/./beta")!);
    await press("3");
    expect(rowById("job/./beta")).toBeNull();
    await press("[");
    expect(rowById("job/./beta")).toHaveAttribute("aria-current", "true");
    expect(rowById("job/./beta")).toHaveFocus();
    await press("]");
    expect(rowById("job/./beta")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Notifications");
  });

  it("a failure stays while its owner is elsewhere and goes when the same action works", async () => {
    mocked(api.restartAllClaude).mockRejectedValueOnce("Work did not quit.").mockResolvedValue(undefined);
    mocked(api.getStatus).mockResolvedValue(payload([{ ...WORK, running: true }, HOME]));
    render(<App />);
    await account("Work");
    const restart = async () => {
      fireEvent.click(screen.getByRole("button", { name: "More actions" }));
      fireEvent.click(screen.getByRole("menuitem", { name: /Restart all Claude windows/ }));
      fireEvent.click(screen.getByText("Restart all", { selector: "button" }));
      await flush();
    };
    const text = "Could not restart Claude windows: Work did not quit.";
    await restart();
    expect(await screen.findByText(text)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    await screen.findByRole("switch", { name: "Open at login" });
    expect(screen.getByText(text)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Accounts" }));
    await account("Work");
    expect(screen.getByText(text)).toBeInTheDocument();
    await restart();
    await waitFor(() => expect(screen.queryByText(text)).toBeNull());
  });

  it("leaving a changed form for another place asks first and keeps the text", async () => {
    render(<App />);
    const work = await expand("Work");
    fireEvent.click(within(work).getByRole("button", { name: "Edit label and color" }));
    fireEvent.change(screen.getByLabelText("Label"), { target: { value: "zz" } });
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    await flush();
    expect(screen.getByText("Discard your changes?")).toBeInTheDocument();
    expect(screen.getByLabelText("Label")).toHaveValue("zz");
    expect(screen.queryByRole("switch", { name: "Open at login" })).toBeNull();
  });

  it("Return in the job edit form does not save over an agent's change that just arrived", async () => {
    const j = failedJob("j");
    const props = { m: online(null), onDone: () => {}, onCancel: () => {} };
    /** Return in a field: the form's submit button gets a click with no pointer (detail 0). */
    const typeAndReturn = async (arrives?: HubJob) => {
      const form = render(<EditForm {...props} j={j} />);
      const field = screen.getByLabelText(/^Working folder/);
      field.focus();
      fireEvent.input(field, { target: { value: "/tmp/x" } });
      if (arrives) form.rerender(<EditForm {...props} j={arrives} />);
      fireEvent.click(screen.getByRole("button", { name: /^Save/ }), { detail: 0 });
      await flush();
      form.unmount();
    };
    await typeAndReturn({ ...j, change: { job: { ...j.job, cmd: ["y"] }, hash: "h", created: "2026-12-24T10:00:00Z", addedBy: null } });
    expect(api.hubEditJob).not.toHaveBeenCalled();
    // With nothing new, the same Return saves at once.
    await typeAndReturn();
    expect(api.hubEditJob).toHaveBeenCalledExactlyOnceWith(null, "j", { cwd: "/tmp/x" });
  });
});
