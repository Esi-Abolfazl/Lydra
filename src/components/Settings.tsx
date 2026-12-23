import { getVersion } from "@tauri-apps/api/app";
import { useEffect, useState } from "react";
import type { UpdatePhase } from "../update";
import type { LogTimeFormat, Settings as S, SettingsPatch } from "../types";
import TrayIconPicker from "./TrayIconPicker";

/** The update state App owns; Settings only renders it. */
export interface Updater {
  phase: UpdatePhase | null;
  version: string | null;
  progress: number;
  /** Resolves true when a release is known. Rejects when the check failed. */
  check: () => Promise<boolean>;
  /** Download if needed, then install and restart. */
  installNow: () => void;
}

interface Props {
  settings: S;
  os: string;
  /** Sync is on for this OS. */
  syncEnabled: boolean;
  /** At least one sync group has 2 or more accounts. */
  syncActive: boolean;
  /** False in a development build: Open at login cannot work there. */
  loginAvailable: boolean;
  onChange: (patch: SettingsPatch) => Promise<S>;
  /** Resolves when done. Rejects with the line to show. */
  onRestartAll: () => Promise<void>;
  updater: Updater;
}

const LOG_TIMES: ReadonlyArray<readonly [LogTimeFormat, string]> = [
  ["day", "20 Dec 10:15:04"],
  ["iso", "2026-12-20 10:15:04"],
  ["time", "10:15:04"],
];

const INTERVALS: ReadonlyArray<readonly [number, string]> = [
  [30, "30 seconds"],
  [60, "1 minute"],
  [120, "2 minutes"],
  [300, "5 minutes"],
  [600, "10 minutes"],
  [1800, "30 minutes"],
  [3600, "1 hour"],
];

export default function Settings({ settings, os, syncEnabled, syncActive, loginAvailable, onChange, onRestartAll, updater }: Props) {
  const [s, setS] = useState(settings);
  const [error, setError] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);

  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [checkResult, setCheckResult] = useState<"idle" | "checking" | "up-to-date" | "error">("idle");
  useEffect(() => {
    getVersion().then(setAppVersion, () => {});
  }, []);

  const checkUpdate = async () => {
    setCheckResult("checking");
    try {
      setCheckResult((await updater.check()) ? "idle" : "up-to-date");
    } catch {
      setCheckResult("error");
    }
  };

  const restart = async () => {
    setRestarting(true);
    setRestartError(null);
    try {
      await onRestartAll();
    } catch (e) {
      setRestartError(String(e));
    } finally {
      setRestarting(false);
    }
  };

  // The switch moves at once; a failed save puts it back.
  const save = async (patch: SettingsPatch) => {
    const before = s;
    setS({ ...s, ...patch });
    try {
      setS(await onChange(patch));
      setError(null);
    } catch (e) {
      setS(before);
      setError(`Could not save: ${e}`);
    }
  };

  const toggle = (id: string, title: string, hint: string, key: "showInDock" | "openAtLogin" | "autoUpdate", disabled = false) => (
    <div className="row">
      <div className="text">
        <label htmlFor={id}>{title}</label>
        <span className="hint">{hint}</span>
      </div>
      <input id={id} type="checkbox" role="switch" checked={s[key]} disabled={disabled} onChange={(e) => save({ [key]: e.target.checked })} />
    </div>
  );

  const known = INTERVALS.some(([n]) => n === s.syncIntervalSecs);
  const options = known ? INTERVALS : [...INTERVALS, [s.syncIntervalSecs, `${s.syncIntervalSecs} seconds`] as const];

  return (
    <div className="settings">
      {os === "macos" && toggle("dock", "Show in Dock", "Off keeps Lydra in the menu bar only.", "showInDock")}
      <TrayIconPicker label={os === "macos" ? "Menu bar icon" : "Tray icon"} value={s.trayIcon} onPick={(v) => void save({ trayIcon: v })} />
      {toggle(
        "login",
        "Open at login",
        loginAvailable ? "Lydra starts hidden in the tray." : "Works in the installed app, not in a development build.",
        "openAtLogin",
        !loginAvailable,
      )}
      {toggle("updates", "Install updates automatically", "Updates download in the background.", "autoUpdate")}
      <div className="row">
        <div className="text">
          <label htmlFor="interval">Sync every</label>
          {!syncEnabled ? (
            <span className="hint">Sync is off on this system.</span>
          ) : (
            !syncActive && <span className="hint">Put 2 accounts in a group on the Accounts tab to sync.</span>
          )}
        </div>
        <select
          id="interval"
          disabled={!syncEnabled || !syncActive}
          value={String(s.syncIntervalSecs)}
          onChange={(e) => save({ syncIntervalSecs: Number(e.target.value) })}
        >
          {options.map(([n, label]) => (
            <option key={n} value={String(n)}>{label}</option>
          ))}
        </select>
      </div>
      <div className="row">
        <div className="text">
          <label htmlFor="log-times">Log times</label>
          <span className="hint">In this Mac's time zone.</span>
        </div>
        <select id="log-times" value={s.logTimeFormat} onChange={(e) => save({ logTimeFormat: e.target.value as LogTimeFormat })}>
          {LOG_TIMES.map(([v, label]) => (
            <option key={v} value={v}>{label}</option>
          ))}
        </select>
      </div>
      {os === "macos" && (
      <div className="row">
        <div className="text">
          <span>Claude windows</span>
          <span className="hint">Use after a Claude update.</span>
        </div>
        <button type="button" className="btn" disabled={restarting} onClick={() => void restart()}>
          {restarting ? "Restarting…" : "Restart all Claude windows"}
        </button>
      </div>
      )}
      <div className="row">
        <span>Lydra{appVersion && ` v${appVersion}`}</span>
        <span className="update-actions">
          {updater.phase === null && checkResult === "up-to-date" && <span className="hint">Up to date</span>}
          {updater.phase === null && checkResult === "error" && <span className="error">Check failed</span>}
          {updater.phase === "downloading" ? (
            <span className="hint">Downloading… {updater.progress}%</span>
          ) : updater.phase !== null && updater.version ? (
            <>
              <span className="hint">v{updater.version} {updater.phase === "ready" ? "ready" : "available"}</span>
              <button type="button" className="btn" onClick={updater.installNow}>Install &amp; restart</button>
            </>
          ) : (
            <button type="button" className="btn" disabled={checkResult === "checking"} onClick={() => void checkUpdate()}>
              {checkResult === "checking" ? "Checking…" : "Check for updates"}
            </button>
          )}
        </span>
      </div>
      {restartError && <p className="error">{restartError}</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
