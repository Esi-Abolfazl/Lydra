import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./api";
import AccountCard from "./components/AccountCard";
import AddAccount from "./components/AddAccount";
import AttentionBlock from "./components/AttentionBlock";
import { BackIcon, GearIcon, PlusIcon, SyncIcon } from "./components/icons";
import Settings from "./components/Settings";
import { checkForUpdate, downloadUpdate, installBeforeQuit, installUpdate, nextUpdatePhase, restartToUpdate, type UpdatePhase } from "./update";
import type { SettingsPatch, SettingsView, StatusPayload } from "./types";

const REFRESH_MS = 30_000;
const UPDATE_EVERY_MS = 6 * 3_600_000;
const UPDATE_RETRY_MS = 5 * 60_000;

export default function App() {
  const [payload, setPayload] = useState<StatusPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"accounts" | "settings">("accounts");
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [settingsDone, setSettingsDone] = useState(false);
  const [warning, setWarning] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [opening, setOpening] = useState<ReadonlySet<string>>(new Set());
  const [openErrors, setOpenErrors] = useState<Record<string, string>>({});
  const latest = useRef(0);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);

  // A result applies only if no newer refresh started after it, so a slow old read never overwrites fresh data.
  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const p = await api.getStatus();
      if (mine !== latest.current) return;
      setPayload(p);
      setError(null);
    } catch (e) {
      if (mine !== latest.current) return;
      setError(`Could not read status: ${e}`);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      clearTimeout(later.current);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  useEffect(() => {
    api.getSettings().then((v) => {
      setSettings(v);
      if (v.warning) setWarning(v.warning);
    }, (e) => setError(`Could not read settings: ${e}`)).finally(() => setSettingsDone(true));
    const un = api.onNavigate((page) => page === "settings" && setView("settings"));
    return () => void un.then((f) => f());
  }, []);

  // App owns the one update state. The refs mirror it so a check fired right after a phase change sees it.
  const [updatePhase, setUpdatePhaseState] = useState<UpdatePhase | null>(null);
  const [updateVersion, setUpdateVersionState] = useState<string | null>(null);
  const [updateProgress, setUpdateProgress] = useState(0);
  const phaseRef = useRef<UpdatePhase | null>(null);
  const versionRef = useRef<string | null>(null);
  const setPhase = (p: UpdatePhase | null) => {
    phaseRef.current = p;
    setUpdatePhaseState(p);
  };
  const setVersion = (v: string | null) => {
    versionRef.current = v;
    setUpdateVersionState(v);
  };
  const autoUpdateRef = useRef(false);
  autoUpdateRef.current = settings?.settings.autoUpdate ?? false;
  const osRef = useRef("");
  osRef.current = settings?.os ?? "";
  const retry = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Always runs, whatever the automatic-install setting says. Resolves true when a release is known; rejects on failure.
  const runUpdateCheck = async (): Promise<boolean> => {
    if (phaseRef.current === "downloading") return true;
    const next = nextUpdatePhase({ phase: phaseRef.current, version: versionRef.current }, await checkForUpdate());
    if (next.phase !== phaseRef.current) setPhase(next.phase);
    setVersion(next.version);
    return next.phase !== null;
  };

  // Resolves true once the update is on disk.
  const download = async (): Promise<boolean> => {
    if (phaseRef.current !== "available") return phaseRef.current === "ready";
    setPhase("downloading");
    setUpdateProgress(0);
    try {
      await downloadUpdate(setUpdateProgress);
      setPhase("ready");
      return true;
    } catch (e) {
      void api.logMessage(`update download failed: ${e}`);
      setPhase("available");
      return false;
    }
  };

  // Windows only downloads: its installer closes the app, so install runs on Quit or on "Restart to update".
  const autoInstall = async () => {
    if (!autoUpdateRef.current || !(await download()) || osRef.current === "windows") return;
    await installUpdate().catch((e) => void api.logMessage(`update install failed: ${e}`));
  };

  const backgroundCheck = () => {
    clearTimeout(retry.current);
    runUpdateCheck().then(autoInstall, (e) => {
      void api.logMessage(`update check failed: ${e}`);
      retry.current = setTimeout(backgroundCheck, UPDATE_RETRY_MS);
    });
  };

  useEffect(() => {
    if (!settingsDone) return;
    backgroundCheck();
    const t = setInterval(backgroundCheck, UPDATE_EVERY_MS);
    return () => {
      clearInterval(t);
      clearTimeout(retry.current);
    };
  }, [settingsDone]);

  const onRestart = async () => {
    if (!(await download())) return;
    try {
      await restartToUpdate();
    } catch (e) {
      void api.logMessage(`restart to update failed: ${e}`);
      setPhase("ready");
    }
  };

  // The tray's Quit (Windows): install a downloaded update, then quit.
  useEffect(() => {
    const un = api.onRequestQuit(() => void installBeforeQuit(api.quitApp, (m) => void api.logMessage(m)));
    return () => void un.then((f) => f());
  }, []);

  const onOpen = async (id: string) => {
    setOpening((s) => new Set(s).add(id));
    setOpenErrors(({ [id]: _gone, ...rest }) => rest);
    try {
      await api.openAccount(id);
    } catch (e) {
      setOpenErrors((m) => ({ ...m, [id]: String(e) }));
    } finally {
      setOpening((s) => {
        const n = new Set(s);
        n.delete(id);
        return n;
      });
      void refresh();
    }
  };

  const onSaveFrame = async (id: string, color: string, label: string): Promise<string | null> => {
    try {
      await api.saveFrame(id, color, label);
      void refresh();
      return null;
    } catch (e) {
      return String(e);
    }
  };

  const onAddAccount = async (name: string): Promise<string | null> => {
    try {
      await api.addAccount(name);
      void refresh();
      return null;
    } catch (e) {
      return String(e);
    }
  };

  const onRemoveAccount = async (id: string): Promise<string | null> => {
    try {
      await api.removeAccount(id);
      void refresh();
      return null;
    } catch (e) {
      return String(e);
    }
  };

  const onSettings = async (patch: SettingsPatch) => {
    const saved = await api.updateSettings(patch);
    setSettings((v) => (v ? { ...v, settings: saved } : v));
    return saved;
  };

  const onSyncNow = async () => {
    await api.syncNow();
    void refresh();
    clearTimeout(later.current);
    later.current = setTimeout(() => void refresh(), 1500);
  };


  return (
    <div className="app">
      <header className="topbar">
        {view === "accounts" ? (
          <>
            <span className="brand">Lydra</span>
            {updatePhase === "ready" && (
              <button type="button" className="btn" title={`Version ${updateVersion} is ready`} onClick={() => void onRestart()}>
                Restart to update
              </button>
            )}
            <button type="button" className="icon-btn" aria-label="Add account" title="Add account" onClick={() => setAdding(true)}>
              <PlusIcon />
            </button>
            <button type="button" className="icon-btn" aria-label="Settings" title="Settings" onClick={() => setView("settings")}>
              <GearIcon />
            </button>
          </>
        ) : (
          <>
            <button type="button" className="icon-btn" aria-label="Back" title="Back" onClick={() => setView("accounts")}>
              <BackIcon />
            </button>
            <h1>Settings</h1>
          </>
        )}
      </header>
      <main className="content">
        {warning && <p className="error">{warning}</p>}
        {view === "settings" ? (
          settings && (
            <Settings
              settings={settings.settings}
              os={settings.os}
              loginAvailable={settings.loginAvailable}
              syncEnabled={payload?.syncEnabled ?? true}
              onChange={onSettings}
              onRestartAll={api.restartAllClaude}
              updater={{ phase: updatePhase, version: updateVersion, progress: updateProgress, check: runUpdateCheck, installNow: () => void onRestart() }}
            />
          )
        ) : (
          <>
            {error && <p className="error">{error}</p>}
            {payload?.error && <p className="error">{payload.error}</p>}
            {adding && (
              <AddAccount
                names={payload?.accounts.map((a) => a.name) ?? []}
                onAdd={onAddAccount}
                onDone={() => setAdding(false)}
              />
            )}
            {payload && <AttentionBlock warnings={payload.taskWarnings} />}
            {payload && payload.accounts.length > 0 && (
              <ul className="a-list">
                {payload.accounts.map((a) => (
                  <AccountCard
                    key={a.id}
                    a={a}
                    nowMs={payload.nowMs}
                    opening={opening.has(a.id)}
                    openError={openErrors[a.id]}
                    otherRunning={payload.accounts.some((o) => o.id !== a.id && o.running)}
                    onOpen={onOpen}
                    onSaveFrame={onSaveFrame}
                    onRemove={onRemoveAccount}
                  />
                ))}
              </ul>
            )}
            {payload && payload.accounts.length === 0 && !adding && (
              <div className="empty-state">
                <p className="title">No accounts yet</p>
                <p className="dim">Add a Claude account to run it in its own window.</p>
                <button type="button" className="btn primary" onClick={() => setAdding(true)}>Add account</button>
                <p className="dim path">Accounts are read from {payload.accountsPath}.</p>
              </div>
            )}
            {!payload && !error && <p className="empty">Loading…</p>}
          </>
        )}
      </main>
      {view === "accounts" && payload && (
        <footer className="footer">
          <span className={`line ${payload.sync && !payload.sync.ok ? "bad" : ""}`}>{payload.syncLine}</span>
          <button type="button" className="quiet nowrap" disabled={payload.syncing} onClick={() => void onSyncNow()}>
            <SyncIcon />
            Sync now
          </button>
        </footer>
      )}
    </div>
  );
}
