import { useState } from "react";
import type { Settings as S, SettingsPatch } from "../types";

interface Props {
  settings: S;
  os: string;
  /** Sync is on for this OS. */
  syncEnabled: boolean;
  /** False in a development build: Open at login cannot work there. */
  loginAvailable: boolean;
  onChange: (patch: SettingsPatch) => Promise<S>;
}

const INTERVALS: ReadonlyArray<readonly [number, string]> = [
  [30, "30 seconds"],
  [60, "1 minute"],
  [120, "2 minutes"],
  [300, "5 minutes"],
  [600, "10 minutes"],
  [1800, "30 minutes"],
  [3600, "1 hour"],
];

export default function Settings({ settings, os, syncEnabled, loginAvailable, onChange }: Props) {
  const [s, setS] = useState(settings);
  const [error, setError] = useState<string | null>(null);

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
          {!syncEnabled && <span className="hint">Sync is off on this system.</span>}
        </div>
        <select
          id="interval"
          value={String(s.syncIntervalSecs)}
          onChange={(e) => save({ syncIntervalSecs: Number(e.target.value) })}
        >
          {options.map(([n, label]) => (
            <option key={n} value={String(n)}>{label}</option>
          ))}
        </select>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
