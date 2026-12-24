import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AgentApp,
  AdoptedJob, ChannelBody, ChannelResult, ChannelsView, DaemonState, HubChannel, HubConfig, HubSource, HubJob, HubNote, LiveSession, MachinesView, Settings, SettingsPatch, SettingsView, StatusPayload, TrayPictures, JobSpec } from "./types";

export const getStatus = () => invoke<StatusPayload>("get_status");
export const getSettings = () => invoke<SettingsView>("get_settings");
export const updateSettings = (patch: SettingsPatch) =>
  invoke<Settings>("update_settings", { patch });
/** The tray icon styles, drawn by the code that draws the tray. */
export const trayIcons = () => invoke<TrayPictures>("tray_icons");
export const syncNow = () => invoke<void>("sync_now");
/** Resolves when the account's window is up. Rejects with a line to show on the card. */
export const openAccount = (id: string) => invoke<void>("open_account", { id });
export const saveFrame = (id: string, color: string, label: string) =>
  invoke<void>("save_frame", { id, color, label });
/** Quits every running Claude window, syncs once, reopens them. Rejects with what did not quit. */
export const restartAllClaude = () => invoke<void>("restart_all_claude");
/** Creates the account and its data folder. Rejects with the line the form shows. */
export const addAccount = (name: string) => invoke<void>("add_account", { name });
/** Removes the account from Lydra. With trashFolder its folder (one Lydra made) moves to the Trash; never deleted for good. */
export const removeAccount = (id: string, trashFolder: boolean) => invoke<void>("remove_account", { id, trashFolder });

/** Puts the account in a sync group; null takes it out of any. Resolves to the saved account. */
export const setAccountGroup = (id: string, group: string | null) =>
  invoke<unknown>("set_account_group", { id, group });
export const setGroupEnvironments = (group: string, on: boolean) =>
  invoke<void>("set_group_environments", { group, on });
export const renameGroup = (from: string, to: string) => invoke<void>("rename_group", { from, to });

/** The menu bar counts and lists these (macOS). */
export const setNeedsYou = (items: { id: string; text: string }[]) => invoke<void>("set_needs_you", { items });
/** A tray item asks the window to show a page: `settings`, `needs`, `needs/<item id>` or `restart-all`. */
export const onNavigate = (cb: (page: string) => void): Promise<UnlistenFn> =>
  listen<string>("navigate", (e) => cb(e.payload));

/** The window reports a problem to the backend log (sync.log). */
export const logMessage = (message: string) => invoke<void>("log_message", { message });
/** Quit for real (the window install step on Windows runs first). */
export const quitApp = () => invoke<void>("quit_app");
/** Links `~/.local/bin/lydra` to the bundled command line tool. Resolves with the link path. */
export const installCli = () => invoke<string>("install_cli");
export type { DaemonState } from "./types";
export const daemonStatus = () => invoke<DaemonState>("daemon_status");
export const openLoginItems = () => invoke<void>("open_login_items");
/** The tray's Quit asks the window to install a downloaded update first (Windows). */
export const onRequestQuit = (cb: () => void): Promise<UnlistenFn> =>
  listen("request-quit", () => cb());

// ---- Background hub: one `hub` command with a named operation (hub_view.rs). `host` null is this Mac. ----
type Host = string | null;
const hub = <T>(op: Record<string, unknown>) => invoke<T>("hub", { op });
export const hubMachines = () => hub<MachinesView>({ op: "machines" });
export const hubHistory = (host: Host, after: string | null) => hub<HubNote[]>({ op: "history", host, after });
export const hubJobs = (host: Host) => hub<HubJob[]>({ op: "jobs", host });
export type JobAct = "approve" | "enable" | "disable" | "run" | "stop" | "remove";
/** `approve` needs the `specHash` the owner reviewed. */
export const hubJobAct = (host: Host, name: string, act: JobAct, specHash?: string | null) =>
  hub<unknown>({ op: "jobAct", host, name, act, specHash: specHash ?? null });
/** An owner edit: applies at once and drops a waiting change. */
export const hubEditJob = (host: Host, name: string, patch: Record<string, unknown>) => hub<{ job?: JobSpec } | null>({ op: "editJob", host, name, patch });
export const hubChangeAct = (host: Host, name: string, act: "approve" | "dismiss", changeHash?: string) =>
  hub<unknown>({ op: "changeAct", host, name, act, changeHash: changeHash ?? null });
export const hubAgents = (host: Host) => hub<AgentApp[]>({ op: "agents", host });
export const hubAddAgent = (host: Host, name: string, slug: string | null) => hub<AgentApp>({ op: "addAgent", host, name, slug });
export const hubRevokeAgent = (host: Host, slug: string) => hub<unknown>({ op: "revokeAgent", host, slug });
/** MCP command and AGENTS.md lines for one agent app on this Mac. Creates its token when missing. */
export const agentSetup = (slug: string, name: string) => hub<string>({ op: "agentSetup", slug, name });
export const hubJobLog = (host: Host, name: string) => hub<{ lines: string[] }>({ op: "jobLog", host, name });
export const hubConfig = (host: Host) => hub<HubConfig>({ op: "config", host });
export const hubChannels = (host: Host) => hub<ChannelsView>({ op: "channels", host });
/** Creates a channel or updates the fields sent. The body may carry the write-only `secret`. */
/** Fired on `window` after a channel is added, changed or removed, so views that cache channel names refetch. */
export const CHANNELS_CHANGED = "lydra:channels-changed";
const changed = <T,>(p: Promise<T>) => p.then((v) => { window.dispatchEvent(new Event(CHANNELS_CHANGED)); return v; });
export const hubPutChannel = (host: Host, name: string, body: ChannelBody) => changed(hub<HubChannel>({ op: "putChannel", host, name, body }));
/** Removes the channel, its secret and every source exception for it. */
export const hubDeleteChannel = (host: Host, name: string) => changed(hub<unknown>({ op: "deleteChannel", host, name }));
/** One test to this channel, ignoring rules and level. Resolves with the outcome, failed or not. */
export const hubTestChannel = (host: Host, name: string) => changed(hub<ChannelResult>({ op: "testChannel", host, name }));
export const hubSources = (host: Host, key?: string) => hub<HubSource[]>({ op: "sources", host, key });
/** `default` removes the exception. */
export const hubSetSource = (host: Host, source: string, channel: string, state: "on" | "off" | "default") =>
  hub<unknown>({ op: "setSource", host, source, channel, state });
/** Reads the certificate fingerprint of a new machine. Sends no token. */
export const hubProbeHost = (url: string) => hub<{ fingerprint: string; host: string | null }>({ op: "probeHost", url });
export const hubAddHost = (name: string, url: string, token: string, fingerprint: string) =>
  hub<unknown>({ op: "addHost", name, url, token, fingerprint });
export const hubRemoveHost = (name: string) => hub<unknown>({ op: "removeHost", name });
export const hubMarkRead = (host: Host, id: string) => hub<unknown>({ op: "markRead", host, id });
export const hubMarkNoteRead = (host: Host, id: string) => hub<unknown>({ op: "markNoteRead", host, id });
export const hubDeleteNotes = (host: Host, ids: string[]) => hub<{ removed: number }>({ op: "deleteNotes", host, ids });
export const hubAdopted = () => hub<{ candidates: string[]; items: AdoptedJob[] }>({ op: "adopted" });
export const hubSetAdopted = (labels: string[]) => hub<unknown>({ op: "setAdopted", labels });
export const hubAdoptedAct = (label: string, act: "run" | "stop") => hub<unknown>({ op: "adoptedAct", label, act });
export const hubAdoptedLog = (label: string) => hub<{ lines: string[] }>({ op: "adoptedLog", label });
/** Rejects with "unknown" when the process list could not be read. */
export const hubSessions = () => hub<LiveSession[]>({ op: "sessions" });
export const hubStopSession = (pid: number, start: number) => hub<unknown>({ op: "stopSession", pid, start });
export const hubInstallDaemon = () => hub<DaemonState>({ op: "installDaemon" });
export const hubOpenPath = (path: string) => hub<unknown>({ op: "openPath", path });
