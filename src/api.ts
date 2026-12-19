import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { Settings, SettingsPatch, SettingsView, StatusPayload } from "./types";

export const getStatus = () => invoke<StatusPayload>("get_status");
export const getSettings = () => invoke<SettingsView>("get_settings");
export const updateSettings = (patch: SettingsPatch) =>
  invoke<Settings>("update_settings", { patch });
export const syncNow = () => invoke<void>("sync_now");
/** Resolves when the account's window is up. Rejects with a line to show on the card. */
export const openAccount = (id: string) => invoke<void>("open_account", { id });
export const saveFrame = (id: string, color: string, label: string) =>
  invoke<void>("save_frame", { id, color, label });
/** Quits every running Claude window, syncs once, reopens them. Rejects with what did not quit. */
export const restartAllClaude = () => invoke<void>("restart_all_claude");
/** Creates the account and its data folder. Rejects with the line the form shows. */
export const addAccount = (name: string) => invoke<void>("add_account", { name });
/** Removes the account from Lydra only. The Claude data folder stays on disk. */
export const removeAccount = (id: string) => invoke<void>("remove_account", { id });

/** The tray's Settings item asks the window to show a page. */
export const onNavigate = (cb: (page: string) => void): Promise<UnlistenFn> =>
  listen<string>("navigate", (e) => cb(e.payload));

/** The window reports a problem to the backend log (sync.log). */
export const logMessage = (message: string) => invoke<void>("log_message", { message });
/** Quit for real (the window install step on Windows runs first). */
export const quitApp = () => invoke<void>("quit_app");
/** Links `~/.local/bin/lydra` to the bundled command line tool. Resolves with the link path. */
export const installCli = () => invoke<string>("install_cli");
/** lydrad's login-agent state; "turnedOff" means the user switched it off in Login Items. */
export type DaemonState =
  | "enabled"
  | "turnedOff"
  | "notRegistered"
  | "notFound"
  | "unsupported"
  | "translocated";
export const daemonStatus = () => invoke<DaemonState>("daemon_status");
export const openLoginItems = () => invoke<void>("open_login_items");
/** MCP commands and AGENTS.md lines that connect an agent to the hub. */
export const agentSetup = () => invoke<string>("agent_setup");
/** The tray's Quit asks the window to install a downloaded update first (Windows). */
export const onRequestQuit = (cb: () => void): Promise<UnlistenFn> =>
  listen("request-quit", () => cb());
